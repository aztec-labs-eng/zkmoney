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
import { useMemo, useRef, useState, type ReactNode } from "react"
import { Navigate, Outlet, useLocation, useNavigate } from "react-router-dom"
import { bytesToHex, createPublicClient, hexToBytes, type Hex, type PublicClient } from "viem"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import {
  isAnyAmountRequest,
  isSplitRequest,
  normalizeTag,
  type PayMethod,
  type Split,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import type { ChainIdentity } from "@obsidion/core/types"
import {
  GradientInitialAvatar,
  GradientText,
  Icon,
  PayOptionRow,
  PickRow,
  PillButton,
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
import { BrandTile } from "../../parts/brand/BrandTile/BrandTile"
import { PaidPill } from "../../parts/PaidPill/PaidPill"
import { useDomLayoutEffect } from "../../parts/useDomEffect"
import { useOpened, useScreenFlow } from "../../parts/useScreenFlow"
import { ExternalWalletPayModal } from "../../requests/ExternalWalletPayModal"
import { OtherWays } from "../../requests/OtherWays/OtherWays"
import { PayMethodView } from "../../requests/PayMethodView/PayMethodView"
import { BootSplash } from "../../shell/PxeBoot/PxeBoot"
import chainsCopy from "@obsidion/wallet-features/chains.copy"
import { resolveAccountlessRequest } from "@obsidion/wallet-features/flows/requests/accountlessRequest"
import { payMethodPage } from "@obsidion/wallet-features/flows/requests/payMethods"
import {
  cameFromPaid,
  fromPaidPath,
} from "@obsidion/wallet-features/flows/requests/requestLandingFlow"
import type { Claim } from "@obsidion/wallet-features/flows/requests/requestLandingTransition"
import {
  anyAmountSend,
  billTitle,
  hostsSignup,
  linkShare,
  paidTitle,
  splitSentShare,
  type LinkShareRoute,
  type SplitSignupRoute,
  settledAmount,
  shareAsk,
  shareHeading,
  ownSplitIndex,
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
import { useSplits } from "@obsidion/wallet-features/flows/splits/useSplits"
import { REQUESTS_PATH } from "@obsidion/wallet-features/requests/nonContactView"
import { payProblemCopy } from "@obsidion/wallet-features/requests/payProblem"
import requestCopy from "@obsidion/wallet-features/requests/RequestLandingScreen/RequestLandingScreen.copy"
import copy from "@obsidion/wallet-features/splits/SplitLandingScreen/SplitLandingScreen.copy"
import { useCountryName } from "../../parts/hooks"
import paid from "../../requests/paidPage.module.css"
import { LinkNotReady } from "../../requests/LinkNotReady/LinkNotReady"
import { PaidClaimNote } from "../../requests/PaidClaimNote/PaidClaimNote"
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
  // Not on chain yet: a link shared before its publish landed. It opens here once it does.
  if (link.kind === "missing") return <LinkNotReady kind="split" page={page} />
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

/** Where each view sits in the payer's way through the link, so a move slides forward or back. */
const STEP_ORDER: Record<string, number> = {
  pick: 0,
  places: 1,
  route: 2,
  account: 3,
  method: 3,
  paid: 4,
}

/** The way the view `view` slid in: forward or back, as a modal's steps; none for the first. */
function useStepDirection(view: string): "fwd" | "back" | undefined {
  const [shown, setShown] = useState<{ view: string; dir?: "fwd" | "back" }>({ view })
  if (shown.view === view) return shown.dir
  const dir = (STEP_ORDER[view] ?? 0) >= (STEP_ORDER[shown.view] ?? 0) ? "fwd" : "back"
  setShown({ view, dir })
  return dir
}

const reducedMotion = () => !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches

/**
 * Swaps the views as a modal swaps its steps: the old view, put back as an inert ghost, leaves
 * sideways, then the card eases to the new view's height as the new view enters. Returns the ref
 * for the view's own element, a child of the card.
 */
function useViewSwap(view: string, dir: "fwd" | "back" | undefined) {
  const step = useRef<HTMLDivElement | null>(null)
  const shown = useRef<{ view: string; node: HTMLDivElement | null }>({ view, node: null })
  useDomLayoutEffect(() => {
    const next = step.current
    const prev = shown.current.node
    const changed = shown.current.view !== view
    shown.current = { view, node: next }
    const card = next?.parentElement
    if (!changed || !dir || !next || !prev || !card || prev.isConnected) return
    if (reducedMotion() || typeof next.getAnimations !== "function") return
    let live = true
    const settle = (els: readonly Element[], then: () => void) =>
      void Promise.allSettled(els.flatMap((el) => el.getAnimations().map((a) => a.finished))).then(
        () => live && then(),
      )
    const unsize = () => {
      card.style.transition = ""
      card.style.height = ""
      card.style.overflow = ""
      card.style.boxSizing = ""
    }
    prev.setAttribute("inert", "")
    prev.setAttribute("aria-hidden", "true")
    prev.dataset.slide = `out-${dir}`
    next.style.display = "none"
    next.before(prev)
    const from = card.getBoundingClientRect().height
    settle([prev], () => {
      prev.remove()
      next.style.display = ""
      const to = card.getBoundingClientRect().height
      if (Math.abs(to - from) > 1) {
        card.style.boxSizing = "border-box"
        card.style.overflow = "hidden"
        card.style.height = `${from}px`
        void card.offsetHeight
        card.style.transition = "height 264ms cubic-bezier(0.16, 1, 0.3, 1)"
        card.style.height = `${to}px`
      }
      settle([next, card], unsize)
    })
    return () => {
      live = false
      prev.remove()
      next.style.display = ""
      unsize()
    }
  }, [view, dir])
  return step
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
        className={`ww-invite__content ww-invite__content--landing ww-invite__content--pay ${styles.page}`}
        data-testid="split-unreadable"
      >
        <p className="ww-paylink-summary__caption">{text}</p>
        {retry && <PrimaryGradientButton title={copy.tryAgain} onClick={retry} />}
      </div>
    </InvitationChrome>
  )
}

/** The amount and what it's for, over each step; the account step also names who pays whom. */
function Hero({
  tag,
  title,
  amount,
  caption,
}: {
  tag?: string
  title?: string
  amount?: string
  caption?: string
}) {
  return (
    <>
      {tag && <GradientInitialAvatar name={tag} size={56} />}
      <div className="ww-paylink-summary">
        {title && <span className="ww-paylink-summary__label">{title}</span>}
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
  const { pathname, hash, search } = useLocation()
  const session = useSession()
  const { page, reads } = session
  const ownSplits = useSplits(session)
  const here = `${pathname}${hash}`
  const countryName = useCountryName()
  const entry = entered?.handle ? normalizeTag(entered.handle) : null
  // The requester on their own link goes to the split's own page, never the payer's.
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
  // A payer not on the list picks which open place to take, when their amounts differ.
  const [placing, setPlacing] = useState(false)
  const toSheet = (share: number, claim?: Claim): LinkShareRoute => ({
    openLinkShare: linkShare(
      split,
      hexToBytes(seed),
      share,
      claim,
      claim && methods.find((m) => m.id === claim.method),
    ),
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
  // A list that names nobody still owing opens on the amounts, with nothing to go back to.
  const opening = splitPicker(split, payer)
  const placesOnly = opening.choices.length === 0 && opening.places !== undefined
  const view = state.step === "pick" && (placing || placesOnly) ? "places" : state.step
  const dir = useStepDirection(view)
  const stepRef = useViewSwap(view, dir)
  const tag = split.requester.tag
  // From the paid page, signing in or up carries the paid query, so the account opens Home bare.
  const returnTo = state.step === "paid" ? fromPaidPath(pathname, hash) : here
  const signIn = () => navigate("/enter", { state: { next: returnTo } })
  // Signup comes back here, and the new account goes on to pay its share.
  const startSignup = () => {
    setSignup(true)
    const hosting: SplitSignupRoute = { next: returnTo, signup: true }
    navigate(returnTo, { replace: true, state: hosting })
  }
  const back = (
    <span className="ww-invite__back">
      <TopNavIconButton
        variant="sheet"
        icon="arrow-left"
        ariaLabel={copy.back}
        onClick={flow.back}
      />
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

  // The requester's own link opens the split's own page, where they see who has paid. A split this
  // device does not hold yet, or splits that failed to load, open the requests list instead.
  if (own && !visitor) {
    const index = ownSplitIndex(ownSplits.records, split)
    if (index !== undefined) return <Navigate to={`/splits/${index}`} replace />
    if (!ownSplits.loaded && !ownSplits.failed) return <BootSplash />
    return <Navigate to={REQUESTS_PATH} replace />
  }
  if (signup)
    return (
      <InvitationChrome page={page}>
        <Outlet />
      </InvitationChrome>
    )
  // E2.Z2 is a sheet over Home, where the wallet is unlocked and ready to send. A share the list took
  // without asking replaces the link, which would only send the payer on again.
  if (state.step === "pay") {
    // Any amount is typed on the send screen, as a long link for any amount hands it there.
    if (isAnyAmountRequest(split)) {
      const send = anyAmountSend(split, hexToBytes(seed), here)
      return <Navigate to={send.to} replace state={send.state} />
    }
    return <Navigate to="/" replace state={toSheet(state.share)} />
  }
  // A share this device said it paid another way is never asked for again. Right after signing in
  // from its paid page Home opens bare; opened again, its sheet opens on its paid page.
  if (signedIn && state.step === "paid" && state.claim)
    return cameFromPaid(search) ? (
      <Navigate to="/" replace />
    ) : (
      <Navigate to="/" replace state={toSheet(state.share, state.claim)} />
    )

  const body = () => {
    switch (state.step) {
      case "pick":
        return placing || placesOnly ? (
          <Places
            split={split}
            checking={!!state.checking}
            flow={flow}
            back={
              !placesOnly && (
                <span className="ww-invite__back">
                  <TopNavIconButton
                    variant="sheet"
                    icon="arrow-left"
                    ariaLabel={copy.back}
                    onClick={() => setPlacing(false)}
                  />
                </span>
              )
            }
          />
        ) : (
          <Picker
            split={split}
            payer={payer}
            picked={state.picked}
            checking={!!state.checking}
            flow={flow}
            foot={accountFoot}
            onPlaces={() => setPlacing(true)}
          />
        )
      case "route": {
        const { title, amount, caption } = shareHeading(split, state.share)
        // Where the list names nobody, the link opened here, so there is nowhere to go back to.
        const opened = splitPicker(split, payer).place !== undefined
        return (
          <>
            {!opened && back}
            <Hero
              {...(isSplitRequest(split) && { tag, title })}
              amount={amount}
              caption={caption}
            />
            <Ways
              split={split}
              methods={methods}
              crypto={state.crypto}
              flow={flow}
              onZkMoney={flow.payZkMoney}
            />
          </>
        )
      }
      case "account": {
        const { amount, caption } = shareHeading(split, state.share)
        return (
          <>
            {back}
            <Hero
              tag={tag}
              title={fmt(copy.payOnZkMoney, { tag })}
              amount={amount}
              caption={caption}
            />
            <div className="ww-claim-modal__actions">
              <PrimaryGradientButton
                title={copy.createAccount}
                buttonStyle="dark"
                onClick={startSignup}
              />
              <PrimaryGradientButton title={copy.signIn} onClick={signIn} />
            </div>
          </>
        )
      }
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
            report={
              // With no amount set, there is nothing for the requester to confirm.
              isAnyAmountRequest(split)
                ? undefined
                : {
                    sending: report.kind === "sending",
                    ...(report.kind === "failed" && { failed: { error: report.error } }),
                    send: flow.sent,
                    confirms: true,
                  }
            }
          />
        )
      }
      case "paid":
        return (
          <div className={paid.page}>
            <div className={paid.top}>
              <PaidPill label={paidTitle(split, state.share)} mine />
              {state.claim && !split.cancelled && split.shares[state.share]?.state === "owed" && (
                <PaidClaimNote
                  tag={tag}
                  at={state.claim.at}
                  {...(state.remind && { remind: state.remind })}
                  onRemind={flow.remind}
                />
              )}
            </div>
            <div className={paid.lead}>
              <h1 className={paid.heading}>{requestCopy.payPrivately}</h1>
              <PrivatePaymentCard
                fromLabel={requestCopy.from}
                toLabel={requestCopy.to}
                caption={requestCopy.privatePayment}
                note={requestCopy.onlyYouSee}
              />
            </div>
            {accountFoot && <div className={paid.foot}>{accountFoot}</div>}
          </div>
        )
    }
  }

  const crypto = state.step === "route" ? state.crypto : undefined
  return (
    <InvitationChrome top page={page}>
      <div
        className={`ww-invite__content ww-invite__content--landing ww-invite__content--pay ${styles.page}`}
        data-testid="split-landing"
        data-step={state.step}
      >
        <div key={view} ref={stepRef} className={styles.step} data-slide={dir}>
          {body()}
        </div>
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

/**
 * S4: the bill, the shares to pick and who has paid. Where the list names nobody, a signed-in payer
 * goes on to pay the open place, and a visitor to its ways to pay, so the list never shows.
 */
function Picker({
  split,
  payer,
  picked,
  checking,
  flow,
  foot,
  onPlaces,
}: {
  split: Split
  payer: string | undefined
  picked?: number
  /** The payer's sends are still unknown, so nothing goes on to be paid. */
  checking: boolean
  flow: SplitLandingFlow
  foot: ReactNode
  /** Opens the open places to pick one by amount, when their amounts differ. */
  onPlaces: () => void
}) {
  const tag = split.requester.tag
  const picker = splitPicker(split, payer, picked)
  const bill = billTitle(split)
  if (picker.cancelled)
    return (
      <>
        <Hero amount={bill} caption={fmt(copy.cancelled, { tag })} />
        {foot}
      </>
    )
  if (picker.settled)
    return (
      <>
        <PaidPill label={isSplitRequest(split) ? copy.paidRow : copy.settled} mine={false} />
        <div className={styles.lead}>
          <h1 className={paid.heading}>
            {copy.yourMoneyIs}
            <br />
            <GradientText gradient="brand" style={{ fontSize: "inherit", fontWeight: "inherit" }}>
              {copy.yourBusiness}
            </GradientText>
          </h1>
          {!isAnyAmountRequest(split) && (
            <PrivacyFlipCard
              {...settledAmount(split)}
              mineLabel={copy.youSee}
              publicLabel={copy.blockchainSees}
            />
          )}
        </div>
        {foot && <div className={paid.foot}>{foot}</div>}
      </>
    )
  if (picker.place !== undefined) return <Spinner size={24} />
  const { open } = picker
  return (
    <>
      <BillHeading title={bill} caption={picker.caption} />
      <div className={styles.rows} role="radiogroup" aria-label={picker.caption}>
        {picker.choices.map((choice) => (
          <PickRow
            key={choice.share}
            name={choice.name}
            value={choice.amount}
            checked={picker.chosen === choice.share}
            onPick={() => flow.pick(choice.share)}
          />
        ))}
        {picker.paid.map(({ name, detail }, i) => (
          <PickRow key={`paid-${i}`} name={name} detail={detail} value={copy.paidRow} />
        ))}
      </div>
      <PrimaryGradientButton
        title={copy.continue}
        isDisabled={picker.chosen === undefined || checking}
        onClick={flow.next}
      />
      {open !== undefined ? (
        <button
          type="button"
          className={`zkm-btn-reset ${styles.notListed}`}
          disabled={checking}
          onClick={() => {
            if (picker.places) return onPlaces()
            flow.pick(open)
            flow.next()
          }}
        >
          {copy.notOnList}
        </button>
      ) : (
        picker.ask && <p className="ww-invite-modal-foot">{picker.ask}</p>
      )}
    </>
  )
}

/** The bill's note over its line, as the list of names sets it. */
function BillHeading({ title, caption }: { title: string; caption: string }) {
  return (
    <div className="ww-paylink-summary">
      <h1 className={styles.bill}>{title}</h1>
      <span className="ww-paylink-summary__note">{caption}</span>
    </div>
  )
}

/** For a payer not on the list: the open places by amount, when they differ, each paid by its own button. */
function Places({
  split,
  checking,
  flow,
  back,
}: {
  split: Split
  checking: boolean
  flow: SplitLandingFlow
  back: ReactNode
}) {
  const places = splitPicker(split).places ?? []
  const link = <Icon name="link" size={16} color="currentColor" />
  return (
    <>
      {back}
      <BillHeading title={billTitle(split)} caption={copy.pickAmount} />
      <div className={styles.rows}>
        {places.map((place) =>
          place.paid ? (
            <PickRow key={place.share} name={place.amount} leading={link} value={copy.paidRow} />
          ) : (
            <PickRow
              key={place.share}
              name={place.amount}
              leading={link}
              action={
                <PillButton
                  label={copy.pay}
                  tone="brand"
                  disabled={checking}
                  onClick={() => {
                    flow.pick(place.share)
                    flow.next()
                  }}
                />
              }
            />
          ),
        )}
      </div>
    </>
  )
}

/** S5: zk.money first, as the way to take, then a crypto wallet and the requester's own ways. */
function Ways({
  split,
  methods,
  crypto,
  flow,
  onZkMoney,
}: {
  split: Split
  methods: readonly PayMethod[]
  crypto?: CryptoPay
  flow: SplitLandingFlow
  onZkMoney: () => void
}) {
  const preparing = crypto?.kind === "preparing"
  const line = () => {
    if (preparing) return copy.preparing
    if (crypto?.kind === "problem") return payProblemCopy(crypto.problem, split.requester.tag)
    return fmt(copy.cryptoBody, { network: chainsCopy.ethereum })
  }
  return (
    <div className={styles.ways}>
      <p className={styles.section}>{copy.howToPay}</p>
      <PayOptionRow
        recommended
        badge={copy.recommended}
        icon={<BrandTile className={styles.brandTile} />}
        title={copy.zkMoney}
        subtitle={copy.zkMoneyBody}
        onClick={onZkMoney}
      />
      <OtherWays
        first={
          <>
            <PayOptionRow
              icon={<Icon name="wallet" size={20} color="var(--text-primary)" />}
              title={copy.cryptoWallet}
              subtitle={line()}
              trailing={preparing ? <Spinner size={16} /> : undefined}
              disabled={preparing || crypto?.kind === "problem"}
              onClick={flow.payCrypto}
            />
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
          </>
        }
        methods={methods}
        onOpen={flow.payMethod}
      />
    </div>
  )
}
