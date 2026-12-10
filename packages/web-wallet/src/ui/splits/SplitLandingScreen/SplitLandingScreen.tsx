/**
 * `/split#<fragment>` (the apex's `/s`): a split bill as a payer opens it. The payer picks their
 * share, or the open place when they are not on the list, then a way to pay it. Where the list
 * names nobody, they take the split's next open place without a pick. With an account they go on to
 * Home, where the share's pay sheet takes it from their balance, and a signup from here comes back
 * to it. Without one they pay by crypto wallet, at an address the requester hears of before it
 * shows, or by one of the requester's own ways, and say so.
 *
 * The split and the requester's pay details are read from the chain by the link's seed, so a
 * visitor with no account reads them before any PXE boots.
 */
import { useMemo, useState, type ReactNode } from "react"
import { Navigate, Outlet, useLocation, useNavigate } from "react-router-dom"
import { bytesToHex, createPublicClient, hexToBytes, type Hex, type PublicClient } from "viem"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { amountBucket, normalizeTag, type PayMethod, type Split } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import type { ChainIdentity } from "@obsidion/core/types"
import {
  GradientInitialAvatar,
  GradientText,
  Icon,
  IconCircle,
  PrimaryGradientButton,
  PrivacyFlipCard,
  PrivatePaymentCard,
  Spinner,
  TopNavIconButton,
} from "@obsidion/web-ds"
import { l1Transport } from "../../../config/env"
import { errorMessage } from "../../../errors/catalog"
import { useAnalytics } from "../../../lib/analytics"
import { fmt } from "../../../lib/fmt"
import { enteredIdentity } from "../../../session/account"
import { rollupAddressOf } from "../../../session/chainIdentity"
import { useSession } from "../../../session/session"
import { InvitationChrome } from "../../onboarding/InvitationChrome"
import { PaidPill } from "../../parts/PaidPill/PaidPill"
import { useOpened, useScreenFlow } from "../../parts/useScreenFlow"
import { ExternalWalletPayModal } from "../../requests/ExternalWalletPayModal"
import { OtherWays } from "../../requests/OtherWays/OtherWays"
import { PayMethodView } from "../../requests/PayMethodView/PayMethodView"
import { BootSplash } from "../../shell/PxeBoot/PxeBoot"
import chainsCopy from "@obsidion/wallet-features/chains.copy"
import { resolveAccountlessRequest } from "@obsidion/wallet-features/flows/requests/accountlessRequest"
import { payMethodPage } from "@obsidion/wallet-features/flows/requests/payMethods"
import {
  hostsSignup,
  linkShare,
  paidTitle,
  splitSentShare,
  type LinkShareRoute,
  type SplitSignupRoute,
  settledAmount,
  shareAsk,
  shareHeading,
  splitPicker,
} from "@obsidion/wallet-features/flows/splits/splitLanding"
import {
  openSplitLandingFlow,
  splitSeed,
  type ShareReports,
  type SplitLandingFlow,
} from "@obsidion/wallet-features/flows/splits/splitLandingFlow"
import {
  splitLandingStep,
  type CryptoPay,
} from "@obsidion/wallet-features/flows/splits/splitLandingTransition"
import { useSplitLink } from "@obsidion/wallet-features/flows/splits/useSplitLink"
import { payProblemCopy } from "@obsidion/wallet-features/requests/payProblem"
import requestCopy from "@obsidion/wallet-features/requests/RequestLandingScreen/RequestLandingScreen.copy"
import shareCopy from "@obsidion/wallet-features/splits/SharePaySheet/SharePaySheet.copy"
import copy from "@obsidion/wallet-features/splits/SplitLandingScreen/SplitLandingScreen.copy"
import { usdAtomicFloor } from "@obsidion/wallet-features/format"
import { useCountryName } from "../../parts/hooks"
import paid from "../../requests/paidPage.module.css"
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
  account = false,
  ...props
}: LandingProps & {
  /**
   * The split the page opens on (0x-hex seed), in place of the link's, as a visitor sees it, or
   * with `account`, as the page's account does.
   */
  seed?: Hex
  account?: boolean
}) {
  const { hash } = useLocation()
  const { page } = useSession()
  const seed = useMemo(() => {
    const read = start ? hexToBytes(start) : splitSeed(hash.replace(/^#/, ""))
    return read && bytesToHex(read)
  }, [start, hash])
  if (!seed) return <Notice text={copy.unreadable} page={page} />
  return <SplitRead key={seed} seed={seed} visitor={!!start && !account} {...props} />
}

function SplitRead({ seed, ...props }: LandingProps & { seed: Hex; visitor: boolean }) {
  const session = useSession()
  const { page } = session
  const { state } = useLocation()
  const { link, retry } = useSplitLink(page, seed)
  const entered = enteredIdentity(
    useStore(session.identity),
    useStore(session.device).passkeyMap,
    page.config.rpId,
  )
  if (link.kind === "loading") return <BootSplash />
  if (link.kind === "missing") return <Notice text={copy.unreadable} page={page} />
  if (link.kind === "failed") return <Notice text={copy.loadFailed} page={page} retry={retry} />
  // A payer who signs up or signs in here starts the page afresh, now with an account. A signup
  // saves its account before it leaves, so the page waits for it to leave.
  return (
    <SplitLanding
      key={entered && !hostsSignup(state) ? "account" : "visitor"}
      seed={seed}
      split={link.split}
      methods={link.methods}
      entered={entered}
      {...props}
    />
  )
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
  entered,
}: LandingProps & {
  seed: Hex
  split: Split
  methods: readonly PayMethod[]
  visitor: boolean
  entered: ReturnType<typeof enteredIdentity>
}) {
  const analytics = useAnalytics()
  const navigate = useNavigate()
  const { pathname, hash } = useLocation()
  const { page, reads } = useSession()
  const here = `${pathname}${hash}`
  const countryName = useCountryName()
  const entry = entered?.handle ? normalizeTag(entered.handle) : null
  // The requester on their own link sees it as a payer with no account does.
  const own = entry !== null && entry === split.requester.tag
  // An account it cannot read pays as a visitor does: the page cannot tell which share is theirs.
  const signedIn = !!entered && !own && !visitor
  // With an account, a payer pays only for themselves: their tag picks their own share.
  const payer = signedIn && entry !== null ? entry : undefined
  const sending = useStore(reads.transfers)
  const paying = useStore(reads.paying)
  const sent = useMemo(
    () => splitSentShare([sending, paying], split, hexToBytes(seed)),
    [sending, paying, split, seed],
  )
  useOpened(() => {
    if (entered === null && !visitor) analytics.reportLanding("split_link")
  })
  const [signup, setSignup] = useState(false)
  const toSheet = (share: number): LinkShareRoute => ({
    openLinkShare: linkShare(split, hexToBytes(seed), share),
  })
  // A share the payer picked stays behind Home, so Back returns to the list.
  const payShare = (share: number) => navigate("/", { state: toSheet(share) })
  const flow = useScreenFlow(
    { split, signedIn, ...(payer && { payer }), sent, payShare },
    (latest) =>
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
  const state = splitLandingStep(
    useStore(flow.state),
    split,
    signedIn ? { ...(payer && { payer }), sent } : undefined,
  )
  const tag = split.requester.tag
  const signIn = () => navigate("/enter", { state: { next: here } })
  // Signup comes back here, and the new account goes on to pay its share.
  const startSignup = () => {
    setSignup(true)
    const hosting: SplitSignupRoute = { next: here, signup: true }
    navigate({ pathname, hash }, { replace: true, state: hosting })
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
  // E2.Z2 is a sheet over Home, where the wallet is unlocked and ready to send. A share the list took
  // without asking replaces the link, which would only send the payer on again.
  if (state.step === "pay") return <Navigate to="/" replace state={toSheet(state.share)} />

  const body = () => {
    switch (state.step) {
      case "pick":
        return (
          <Picker
            split={split}
            payer={payer}
            picked={state.picked}
            checking={!!state.checking}
            flow={flow}
            foot={accountFoot}
          />
        )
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
        const { report } = state
        return (
          <PayMethodView
            mark={<GradientInitialAvatar name={tag} size={56} />}
            amount={shareHeading(split, state.share).amount}
            shown={payMethodPage(shareAsk(split, state.share), method, countryName)}
            tag={tag}
            onBack={flow.back}
            report={{
              sending: report.kind === "sending",
              ...(report.kind === "failed" && { failed: { error: report.error } }),
              send: flow.sent,
              confirms: true,
            }}
          />
        )
      }
      case "paid":
        return (
          <>
            <PaidPill label={paidTitle(split, state.share)} mine />
            <h1 className={paid.heading}>{requestCopy.payPrivately}</h1>
            <PrivatePaymentCard
              fromLabel={requestCopy.from}
              toLabel={requestCopy.to}
              caption={requestCopy.privatePayment}
              note={requestCopy.onlyYouSee}
            />
            {accountFoot && <div className={paid.foot}>{accountFoot}</div>}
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
          onPaid={() => {
            if (!own)
              analytics.fireEvent("request_paid", {
                source: "link",
                route: "ethereum",
                split: true,
                amount_bucket: amountBucket(crypto.packet.amountAtomic, split.token.decimals),
              })
            flow.cryptoPaid()
          }}
        />
      )}
    </InvitationChrome>
  )
}

/**
 * S4: who is splitting, who has paid, and the shares to pick. Where the list names nobody, the page
 * shows the open place's share as E2.Z2 lays out a share to pay.
 */
function Picker({
  split,
  payer,
  picked,
  checking,
  flow,
  foot,
}: {
  split: Split
  payer: string | undefined
  picked?: number
  /** The payer's sends are still unknown, so nothing goes on to be paid. */
  checking: boolean
  flow: SplitLandingFlow
  foot: ReactNode
}) {
  const tag = split.requester.tag
  const picker = splitPicker(split, payer, picked)
  const splitting = fmt(copy.splitting, { tag })
  if (picker.cancelled)
    return (
      <>
        <Hero tag={tag} title={splitting} amount={split.note || copy.title} />
        <p className="ww-paylink-summary__caption">{fmt(copy.cancelled, { tag })}</p>
        {foot}
      </>
    )
  if (picker.settled)
    return (
      <>
        <PaidPill label={copy.settled} mine={false} />
        <div className={styles.lead}>
          <h1 className={paid.heading}>
            {copy.yourMoneyIs}
            <br />
            <GradientText gradient="brand" style={{ fontSize: "inherit", fontWeight: "inherit" }}>
              {copy.yourBusiness}
            </GradientText>
          </h1>
          <PrivacyFlipCard
            {...settledAmount(split)}
            mineLabel={copy.youSee}
            publicLabel={copy.blockchainSees}
          />
        </div>
        {foot && <div className={paid.foot}>{foot}</div>}
      </>
    )
  if (picker.place !== undefined)
    return (
      <OpenShare
        split={split}
        share={picker.place}
        signedIn={!!payer}
        checking={checking}
        flow={flow}
      />
    )
  return (
    <>
      <Hero
        tag={tag}
        title={splitting}
        amount={split.note || copy.title}
        caption={fmt(picker.even ? copy.splitEvenly : copy.splitBetween, {
          total: picker.total,
          count: picker.people,
        })}
      />
      <div className="ww-choose-name__routes" role="radiogroup" aria-labelledby="ww-split-pick">
        <p id="ww-split-pick" className={`${styles.section} ${styles.listSection}`}>
          {copy.whichOne}
        </p>
        {picker.choices.map((choice) => (
          <button
            key={choice.share}
            type="button"
            role="radio"
            aria-checked={picker.chosen === choice.share}
            className="zkm-btn-reset ww-choose-name__route"
            onClick={() => flow.pick(choice.share)}
          >
            <span className="ww-choose-name__dot" />
            {"open" in choice ? (
              <>
                <IconCircle name="person" size={28} glyphSize={14} />
                <span>{copy.notOnList}</span>
              </>
            ) : (
              <>
                <GradientInitialAvatar name={choice.name} size={28} />
                <span>{choice.name}</span>
                <b>{choice.amount}</b>
              </>
            )}
          </button>
        ))}
      </div>
      {picker.foot && <p className="ww-invite-modal-foot">{picker.foot}</p>}
      <PrimaryGradientButton
        title={copy.continue}
        isDisabled={picker.chosen === undefined || checking}
        onClick={flow.next}
      />
    </>
  )
}

/**
 * The open place's share, laid out as E2.Z2: who to pay and for what, the amount on a card, and
 * Pay, which goes on as Continue does. A signed-in payer also sees their balance.
 */
function OpenShare({
  split,
  share,
  signedIn,
  checking,
  flow,
}: {
  split: Split
  share: number
  signedIn: boolean
  checking: boolean
  flow: SplitLandingFlow
}) {
  const session = useSession()
  const main = useStore(session.balances.view).main
  const decimals = useStore(session.mainToken)?.decimals ?? DEFAULT_DECIMALS
  const { title, caption, amount } = shareHeading(split, share)
  return (
    <>
      <div className={styles.shareHead}>
        <h1 className={styles.shareTitle}>{title}</h1>
        <p className={styles.shareCaption}>{caption}</p>
      </div>
      <div className={styles.shareAmount}>
        <span className={styles.shareFigure}>{amount}</span>
        {signedIn && main && (
          <span className={styles.shareBalance}>
            {fmt(shareCopy.balance, { amount: usdAtomicFloor(main.atomic, decimals) })}
          </span>
        )}
      </div>
      <PrimaryGradientButton title={copy.pay} isDisabled={checking} onClick={flow.next} />
    </>
  )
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
      <div className="ww-paymethods">
        <p className={styles.section}>{copy.howToPay}</p>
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
        <OtherWays
          lead={{
            icon: "lock-shield",
            title: copy.zkMoney,
            body: copy.zkMoneyBody,
            onOpen: flow.payZkMoney,
          }}
          methods={methods}
          onOpen={flow.payMethod}
        />
      </div>
    </>
  )
}
