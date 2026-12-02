/**
 * `/split#<fragment>` (the apex's `/s`): a split bill as a payer opens it. The payer picks their
 * share, or the open place when they are not on the list, then a way to pay it. With an account the
 * share hands off to the contact send screen. Without one they pay by crypto wallet, at an address
 * the requester hears of before it shows, or by one of the requester's own ways, and say so.
 *
 * The split and the requester's pay details are read from the chain by the link's seed, so a
 * visitor with no account reads them before any PXE boots.
 */
import { useMemo, useState, type ReactNode } from "react"
import { Outlet, useLocation, useNavigate } from "react-router-dom"
import { bytesToHex, createPublicClient, hexToBytes, type Hex, type PublicClient } from "viem"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { normalizeTag, type PayMethod, type Split } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import type { ChainIdentity } from "@obsidion/core/types"
import {
  FactBox,
  GradientInitialAvatar,
  Icon,
  PrimaryGradientButton,
  Spinner,
  TopNavIconButton,
  type IconName,
} from "@obsidion/web-ds"
import { l1Transport } from "../../../config/env"
import { errorMessage } from "../../../errors/catalog"
import { useAnalytics } from "../../../lib/analytics"
import { fmt } from "../../../lib/fmt"
import { enteredIdentity } from "../../../session/account"
import { rollupAddressOf } from "../../../session/chainIdentity"
import { useSession } from "../../../session/session"
import { InvitationChrome } from "../../onboarding/InvitationChrome"
import { writeClipboard } from "../../parts/hooks"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { ExternalWalletPayModal } from "../../requests/ExternalWalletPayModal"
import { BootSplash } from "../../shell/PxeBoot/PxeBoot"
import chainsCopy from "@obsidion/wallet-features/chains.copy"
import { openCopyFlow } from "@obsidion/wallet-features/flows/copyFlow"
import { resolveAccountlessRequest } from "@obsidion/wallet-features/flows/requests/accountlessRequest"
import {
  paidTitle,
  payMethodPage,
  payMethodRow,
  shareHeading,
  splitPicker,
} from "@obsidion/wallet-features/flows/splits/splitLanding"
import {
  openSplitLandingFlow,
  splitSeed,
  type ShareReports,
  type SplitLandingFlow,
} from "@obsidion/wallet-features/flows/splits/splitLandingFlow"
import type { CryptoPay } from "@obsidion/wallet-features/flows/splits/splitLandingTransition"
import { useSplitLink } from "@obsidion/wallet-features/flows/splits/useSplitLink"
import { payProblemCopy } from "@obsidion/wallet-features/requests/payProblem"
import copy from "@obsidion/wallet-features/splits/SplitLandingScreen/SplitLandingScreen.copy"
import styles from "./SplitLandingScreen.module.css"

interface LandingProps {
  node: AztecNode
  chainIdentity?: ChainIdentity
  /** What tells the requester of an address or a payment; tests and dev mocks replace it. */
  reports?: ShareReports
  /** What resolves a share's deposit address; tests replace it. */
  resolveRequest?: typeof resolveAccountlessRequest
}

export function SplitLandingScreen({
  seed: start,
  ...props
}: LandingProps & {
  /** The split the page opens on (0x-hex seed), in place of the link's, as a visitor sees it. */
  seed?: Hex
}) {
  const { hash } = useLocation()
  const { page } = useSession()
  const seed = useMemo(() => {
    const read = start ? hexToBytes(start) : splitSeed(hash.replace(/^#/, ""))
    return read && bytesToHex(read)
  }, [start, hash])
  if (!seed) return <Notice text={copy.unreadable} page={page} />
  return <SplitRead key={seed} seed={seed} visitor={!!start} {...props} />
}

function SplitRead({ seed, ...props }: LandingProps & { seed: Hex; visitor: boolean }) {
  const { page } = useSession()
  const { link, retry } = useSplitLink(page, seed)
  if (link.kind === "loading") return <BootSplash />
  if (link.kind === "missing") return <Notice text={copy.unreadable} page={page} />
  if (link.kind === "failed") return <Notice text={copy.loadFailed} page={page} retry={retry} />
  return <SplitLanding seed={seed} split={link.split} methods={link.methods} {...props} />
}

/** A link that shows no split: unreadable, or not read yet. */
function Notice({
  text,
  page,
  retry,
}: {
  text: string
  page: ReturnType<typeof useSession>["page"]
  retry?: () => void
}) {
  return (
    <InvitationChrome page={page}>
      <div
        className="ww-invite__content ww-invite__content--landing ww-invite__content--pay"
        data-testid="split-unreadable"
      >
        <p className="ww-paylink-summary__caption">{text}</p>
        {retry && <PrimaryGradientButton title={copy.tryAgain} onClick={retry} />}
      </div>
    </InvitationChrome>
  )
}

/** The requester, the amount and what it's for, over each step. */
function Hero({
  tag,
  title,
  amount,
  caption,
}: {
  tag: string
  title: string
  amount?: string
  caption?: string
}) {
  return (
    <>
      <GradientInitialAvatar name={tag} size={56} />
      <div className="ww-paylink-summary">
        <span className="ww-paylink-summary__label">{title}</span>
        {amount && <span className="ww-paylink-summary__amount">{amount}</span>}
        {caption && <span className="ww-paylink-summary__note">{caption}</span>}
      </div>
    </>
  )
}

function SplitLanding({
  seed,
  split,
  methods,
  node,
  chainIdentity,
  reports,
  resolveRequest = resolveAccountlessRequest,
  visitor,
}: LandingProps & { seed: Hex; split: Split; methods: readonly PayMethod[]; visitor: boolean }) {
  const analytics = useAnalytics()
  const navigate = useNavigate()
  const { pathname, hash } = useLocation()
  const session = useSession()
  const { page } = session
  const here = `${pathname}${hash}`
  const entered = enteredIdentity(
    useStore(session.identity),
    useStore(session.device).passkeyMap,
    page.config.rpId,
  )
  // The requester on their own link sees it as a payer with no account does.
  const own = !!entered?.handle && normalizeTag(entered.handle) === split.requester.tag
  const signedIn = entered !== null && !own && !visitor
  const [signup, setSignup] = useState(false)
  const flow = useScreenFlow({ split, signedIn, navigate, link: here }, (latest) =>
    openSplitLandingFlow(
      {
        page,
        seed: hexToBytes(seed),
        rollupAddress: () => rollupAddressOf(analytics, page, node, chainIdentity),
        publicClient: () =>
          createPublicClient({
            chain: page.config.l1Chain,
            transport: l1Transport(page.config),
          }) as PublicClient,
        resolveRequest,
        ...(reports && { reports }),
      },
      latest,
    ),
  )
  const state = useStore(flow.state)
  const tag = split.requester.tag
  const signIn = () => navigate("/enter", { state: { next: here } })
  // Signup returns here, where the account hands the share to the send screen.
  const startSignup = () => {
    setSignup(true)
    navigate({ pathname, hash }, { replace: true, state: { next: here } })
  }
  const back = (
    <span className="ww-invite__back">
      <TopNavIconButton icon="arrow-left" ariaLabel={copy.back} onClick={flow.back} />
    </span>
  )
  const accountFoot = !signedIn && (
    <>
      <PrimaryGradientButton title={copy.createAccount} onClick={startSignup} />
      <p className="ww-invite-modal-foot">
        {copy.haveAccount}{" "}
        <button type="button" className="zkm-btn-reset ww-invite__link" onClick={signIn}>
          {copy.signIn}
        </button>
      </p>
    </>
  )

  if (signup)
    return (
      <InvitationChrome page={page}>
        <Outlet />
      </InvitationChrome>
    )

  const body = () => {
    switch (state.step) {
      case "pick":
        return <Picker split={split} picked={state.picked} flow={flow} foot={accountFoot} />
      case "route":
        return (
          <>
            {back}
            <Hero tag={tag} {...shareHeading(split, state.share)} />
            <Ways split={split} methods={methods} crypto={state.crypto} flow={flow} />
          </>
        )
      case "account":
        return (
          <>
            {back}
            <Hero tag={tag} {...shareHeading(split, state.share)} />
            <p className="ww-paylink-summary__caption">{copy.zkMoneyBody}</p>
            <div className="ww-claim-modal__actions">
              <PrimaryGradientButton title={copy.signIn} onClick={signIn} />
              <PrimaryGradientButton
                title={copy.createAccount}
                buttonStyle="dark"
                onClick={startSignup}
              />
            </div>
          </>
        )
      case "method": {
        const method = methods.find((m) => m.id === state.method)
        if (!method) return null
        const shown = payMethodPage(split, state.share, method)
        const { amount } = shareHeading(split, state.share)
        const sending = state.report.kind === "sending"
        return (
          <>
            {back}
            <Hero tag={tag} title={shown.title} amount={amount} caption={shown.how} />
            <Details details={shown.details} />
            {state.report.kind === "failed" && (
              <p className="ww-invite-modal-error" role="alert">
                {errorMessage(state.report.error)}
              </p>
            )}
            <div className="ww-claim-modal__actions">
              <PrimaryGradientButton
                title={copy.method.sent}
                isLoading={sending}
                isDisabled={sending}
                onClick={flow.sent}
              />
              {shown.open && (
                <PrimaryGradientButton
                  title={shown.open.label}
                  buttonStyle="dark"
                  onClick={() => window.open(shown.open?.href, "_blank", "noopener,noreferrer")}
                />
              )}
            </div>
            <p className="ww-invite-modal-foot">{fmt(copy.method.confirms, { tag })}</p>
          </>
        )
      }
      case "paid":
        return (
          <>
            <span className="ww-invite-modal-badge">
              <Icon name="check" size={32} color="#fff" />
            </span>
            <div className="ww-paylink-summary">
              <span className="ww-paylink-summary__amount">{paidTitle(split, state.share)}</span>
              <span className="ww-paylink-summary__note">{copy.payPrivately}</span>
            </div>
            {accountFoot}
          </>
        )
    }
  }

  const crypto = state.step === "route" ? state.crypto : undefined
  return (
    <InvitationChrome page={page}>
      <div
        className="ww-invite__content ww-invite__content--landing ww-invite__content--pay"
        data-testid="split-landing"
        data-step={state.step}
      >
        {body()}
      </div>
      {crypto?.kind === "ready" && (
        <ExternalWalletPayModal
          packet={crypto.packet}
          result={crypto.result}
          onClose={flow.closeCrypto}
          onFeeChanged={flow.retryCrypto}
          onPaid={flow.cryptoPaid}
        />
      )}
    </InvitationChrome>
  )
}

/** S4: who is splitting, the owed shares to pick from, and who has paid. */
function Picker({
  split,
  picked,
  flow,
  foot,
}: {
  split: Split
  picked?: number
  flow: SplitLandingFlow
  foot: ReactNode
}) {
  const tag = split.requester.tag
  const picker = splitPicker(split)
  const splitting = fmt(copy.splitting, { tag })
  if (picker.settled)
    return (
      <>
        <Hero tag={tag} title={splitting} amount={split.note || copy.title} />
        <p className="ww-paylink-summary__caption">{copy.settled}</p>
        {foot}
      </>
    )
  return (
    <>
      <Hero
        tag={tag}
        title={splitting}
        amount={split.note || copy.title}
        caption={picker.sameAmount ? copy.sameAmount : copy.ownAmounts}
      />
      <div className="ww-choose-name__routes" role="radiogroup" aria-labelledby="ww-split-pick">
        <p id="ww-split-pick" className="ww-choose-name__label">
          {copy.whichOne}
        </p>
        {picker.choices.map((choice) => (
          <button
            key={choice.share}
            type="button"
            role="radio"
            aria-checked={picked === choice.share}
            className="zkm-btn-reset ww-choose-name__route"
            onClick={() => flow.pick(choice.share)}
          >
            <span className="ww-choose-name__dot" />
            {choice.name !== undefined && <GradientInitialAvatar name={choice.name} size={28} />}
            <span>{choice.name ?? copy.notOnList}</span>
            <b>{choice.amount}</b>
          </button>
        ))}
      </div>
      {picker.foot && <p className="ww-invite-modal-foot">{picker.foot}</p>}
      <PrimaryGradientButton
        title={copy.continue}
        isDisabled={picked === undefined}
        onClick={flow.next}
      />
    </>
  )
}

const METHOD_ICON: Record<PayMethod["kind"], IconName> = {
  bank: "bank",
  app: "payments-arrows",
  crypto: "coins",
  other: "payments-arrows",
}

/** S5: the crypto wallet first, then zk.money and the requester's own ways. */
function Ways({
  split,
  methods,
  crypto,
  flow,
}: {
  split: Split
  methods: readonly PayMethod[]
  crypto?: CryptoPay
  flow: SplitLandingFlow
}) {
  const preparing = crypto?.kind === "preparing"
  const line = () => {
    if (preparing) return copy.preparing
    if (crypto?.kind === "problem") return payProblemCopy(crypto.problem, split.requester.tag)
    return fmt(copy.cryptoBody, { network: chainsCopy.ethereum })
  }
  return (
    <>
      <p className="ww-paylink-summary__caption">{copy.howToPay}</p>
      <div className="ww-paymethods">
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-deposit__connect ww-paymethod ww-paymethod--best"
          data-testid="split-pay-crypto"
          disabled={preparing || crypto?.kind === "problem"}
          onClick={flow.payCrypto}
        >
          <span className="ww-paymethod__flag">
            <span>{copy.recommended}</span>
          </span>
          <span className="ww-deposit__connect-icon">
            <Icon name="wallet" size={24} color="#fff" />
          </span>
          <span className="ww-deposit__connect-text">
            <b>{copy.cryptoWallet}</b>
            <span>{line()}</span>
          </span>
          {preparing ? (
            <Spinner size={16} />
          ) : (
            <Icon name="chevron-right" size={16} color="var(--text-secondary)" />
          )}
        </button>
        {crypto?.kind === "failed" &&
          (crypto.final ? (
            <p className="ww-invite-modal-error" role="alert">
              {errorMessage(crypto.error)}
            </p>
          ) : (
            <>
              {crypto.error !== undefined && (
                <p className="ww-invite-modal-error" role="alert">
                  {errorMessage(crypto.error)}
                </p>
              )}
              <PrimaryGradientButton title={copy.tryAgain} onClick={flow.retryCrypto} />
            </>
          ))}
        <p className="ww-choose-name__label">{copy.otherWays}</p>
        <WayRow
          icon="lock-shield"
          title={copy.zkMoney}
          body={copy.zkMoneyBody}
          onOpen={flow.payZkMoney}
        />
        {methods.map((method) => (
          <WayRow
            key={method.id}
            icon={METHOD_ICON[method.kind]}
            {...payMethodRow(method)}
            onOpen={() => flow.payMethod(method.id)}
          />
        ))}
      </div>
    </>
  )
}

function WayRow({
  icon,
  title,
  body,
  onOpen,
}: {
  icon: IconName
  title: string
  body: string
  onOpen: () => void
}) {
  return (
    <button
      type="button"
      className="zkm-btn-reset zkm-pressable ww-deposit__connect ww-paymethod"
      onClick={onOpen}
    >
      <span className="ww-deposit__connect-icon">
        <Icon name={icon} size={24} color="#fff" />
      </span>
      <span className="ww-deposit__connect-text">
        <b>{title}</b>
        <span>{body}</span>
      </span>
      <Icon name="chevron-right" size={16} color="var(--text-secondary)" />
    </button>
  )
}

/** S13/S14: a way's details, each with its copy button. */
function Details({ details }: { details: ReturnType<typeof payMethodPage>["details"] }) {
  const { page } = useSession()
  const copying = useScreenFlow(page, () => openCopyFlow({ clock: page, write: writeClipboard }))
  const copied = useStore(copying.state, (s) => s.copied?.key)
  return (
    <FactBox
      facts={details.map(({ label, shown, value }) => ({
        label,
        value: (
          <span className={styles.value}>
            {shown}
            <button
              type="button"
              className={`zkm-btn-reset zkm-pressable ${styles.copy}`}
              aria-label={fmt(copy.copy, { label })}
              onClick={() => copying.copy(label, value)}
            >
              <Icon
                name={copied === label ? "check" : "copy"}
                size={16}
                color={copied === label ? "var(--accent-green)" : "var(--text-secondary)"}
              />
            </button>
          </span>
        ),
      }))}
    />
  )
}
