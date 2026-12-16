/**
 * `/pay/<tag>[#<fragment>]` and the older `/request#<fragment>` — the payer's entry to a payee.
 * A fragment is a request link; a bare `/pay/<tag>` is a standing any-amount request for the tag.
 *
 * With a local identity the packet validates (legacy links tolerated) and the flow hands off to the
 * existing contact send screen with the request in router state. Without one it renders the
 * invitation landing: the requested amount over a choice of how to pay — signing up, or an external
 * L1 wallet paying the requester's SIPA deposit address.
 *
 * The SIPA resolve runs on mount, outside AccountGate. A signed-out visit boots no PXE until it
 * picks zk.money. An embedded `sipaAddress` is the payee directly; without one the tag CCIP-resolves
 * to one.
 * A payment at the address sends no XMTP signal (no account) — the requester's wallet joins the
 * claimed deposit to the minted row by address instead. A payer who paid one of the requester's own
 * ways says so from a throwaway identity, and the requester confirms it.
 */
import { useMemo, useState } from "react"
import { Outlet, useLocation, useNavigate, useParams } from "react-router-dom"
import { createPublicClient, type PublicClient } from "viem"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import {
  requestAmountBucket,
  normalizeTag,
  type RequestInlinePacket,
  serviceStatus,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import type { ChainIdentity } from "@obsidion/core/types"
import { bundledLinkLocator, decodeLinkFragment, LinkKind } from "@obsidion/sdk"
import {
  BackButton,
  Card,
  Icon,
  PayOptionRow,
  PrimaryGradientButton,
  PrivatePaymentCard,
  ScreenNavBar,
  Spinner,
  TextLink,
} from "@obsidion/web-ds"
import { l1Transport } from "../../../config/env"
import { useAnalytics } from "../../../lib/analytics"
import { usdBalance } from "../../parts/format"
import { useBack, useCountryName, useLinkSharing } from "../../parts/hooks"
import { PaidPill } from "../../parts/PaidPill/PaidPill"
import { BootSplash, usePxeBoot } from "../../shell/PxeBoot/PxeBoot"
import { enteredIdentity } from "../../../session/account"
import { rollupAddressOf } from "../../../session/chainIdentity"
import { useSession } from "../../../session/session"
import { recipientNotUpgradedCopy } from "@obsidion/wallet-features/migration/upgradeCopy"
import { InvitationChrome } from "../../onboarding/InvitationChrome"
import { LinkNotReady } from "../LinkNotReady/LinkNotReady"
import { resolveAccountlessRequest } from "@obsidion/wallet-features/flows/requests/accountlessRequest"
import type { TagWarning } from "@obsidion/wallet-features/flows/requests/accountlessRequest"
import { ExternalWalletPayModal } from "../ExternalWalletPayModal"
import { OtherWays } from "../OtherWays/OtherWays"
import { PayMethodView } from "../PayMethodView/PayMethodView"
import { payMethodPage, requestAsk } from "@obsidion/wallet-features/flows/requests/payMethods"
import { reportPaidAnotherWay } from "@obsidion/wallet-features/flows/requests/requestReports"
import { usePayMethods } from "@obsidion/wallet-features/flows/requests/usePayMethods"
import { requestAmountDisplay } from "@obsidion/wallet-features/flows/requests/requestLink"
import {
  landingPacket,
  openAccountlessRequestFlow,
  openSignedInRequestFlow,
  requestPaidTitle,
  type RequestReports,
} from "@obsidion/wallet-features/flows/requests/requestLandingFlow"
import { payProblemCopy, refusesRequester } from "@obsidion/wallet-features/requests/payProblem"
import { fireRequestOpened } from "@obsidion/wallet-features/flows/requestOpened"
import { resolveShortRequest } from "@obsidion/wallet-features/flows/requests/shortRequest"
import { openShortLinkFlow } from "@obsidion/wallet-features/flows/shortLinkFlow"
import type { PayStart } from "@obsidion/wallet-features/requests/payStart"
import { errorMessage } from "../../../errors/catalog"
import { fmt } from "../../../lib/fmt"
import copy from "@obsidion/wallet-features/requests/RequestLandingScreen/RequestLandingScreen.copy"
import { useOpened, useScreenFlow } from "../../parts/useScreenFlow"
import paid from "../paidPage.module.css"
import { PaidClaimNote } from "../PaidClaimNote/PaidClaimNote"

function tagWarningCopy(warning: TagWarning, tag: string): string {
  return fmt(copy.tagWarning, {
    warning:
      warning === "notUpgraded"
        ? recipientNotUpgradedCopy.title(tag)
        : fmt(copy.tagWarnings[warning], { tag }),
  })
}

/** A short link's fragment is looked up on chain first and replaced by the request it stands for. */
export function RequestLandingScreen(props: {
  node: AztecNode
  chainIdentity?: ChainIdentity
  /** The request the page opens on, with its pay sheet open, in place of the link's. */
  start?: PayStart
  /** What resolves an accountless request's payee, token and amount; tests replace it. */
  resolveRequest?: typeof resolveAccountlessRequest
  /** What tells the requester of a payment made another way; tests and dev mocks replace it. */
  reports?: RequestReports
}) {
  const location = useLocation()
  const fragment = location.hash.replace(/^#/, "")
  const short = useMemo(() => {
    const decoded = decodeLinkFragment(fragment)
    return decoded?.kind === LinkKind.Request ? decoded.seed : undefined
  }, [fragment])
  return short ? (
    <ShortRequestLanding key={fragment} seed={short} node={props.node} />
  ) : (
    <FullRequestLanding {...props} />
  )
}

function ShortRequestLanding({ seed, node }: { seed: Uint8Array; node: AztecNode }) {
  // A browser with no account has no contract service; the bundled class still finds the link.
  const { contractService } = useSession()
  const contracts = useStore(contractService, serviceStatus) === "ready"
  // A ready contract service knows the deployment's link classes too, so the lookup starts over.
  return (
    <ShortRequestLookup key={String(contracts)} seed={seed} node={node} contracts={contracts} />
  )
}

function ShortRequestLookup({
  seed,
  node,
  contracts,
}: {
  seed: Uint8Array
  node: AztecNode
  contracts: boolean
}) {
  const navigate = useNavigate()
  const location = useLocation()
  const session = useSession()
  const flow = useScreenFlow(
    {
      open: (fragment: string) =>
        navigate(`${location.pathname}#${fragment}`, { replace: true, state: location.state }),
    },
    (latest) =>
      contracts
        ? openShortLinkFlow(
            {
              page: session.page,
              seed,
              needs: { contractService: session.contractService },
              find: (linkSeed, _signal, { contractService }) =>
                resolveShortRequest(node, contractService, linkSeed),
            },
            latest,
          )
        : openShortLinkFlow(
            {
              page: session.page,
              seed,
              needs: {},
              find: (linkSeed) => resolveShortRequest(node, bundledLinkLocator, linkSeed),
            },
            latest,
          ),
  )
  const unpublished = useStore(flow.unpublished)
  return unpublished ? <LinkNotReady kind="request" page={session.page} /> : <BootSplash />
}

function FullRequestLanding({
  node,
  chainIdentity,
  start,
  resolveRequest,
  reports,
}: {
  node: AztecNode
  chainIdentity?: ChainIdentity
  start?: PayStart
  resolveRequest?: typeof resolveAccountlessRequest
  reports?: RequestReports
}) {
  const location = useLocation()
  const { tag: pathTag } = useParams()
  const fragment = location.hash.replace(/^#/, "")
  // A signed-in payer who chose the Ethereum route on the send sheet comes back here for it.
  const forceExternal = (location.state as { external?: boolean } | null)?.external === true
  const session = useSession()
  const entered = enteredIdentity(
    useStore(session.identity),
    useStore(session.device).passkeyMap,
    session.page.config.rpId,
  )
  const standing = !fragment && pathTag !== undefined
  const read = useMemo(() => landingPacket(fragment, pathTag), [fragment, pathTag])
  const packet = start?.request ?? read
  // The loaded identity + MSK breadcrumb. An unreadable identity is not a visitor's.
  const identity = entered ?? undefined
  const hasIdentity = entered !== null

  if (!packet) {
    return (
      <div className="ww-flow" data-testid="request-unreadable">
        <ScreenNavBar title={copy.title} />
        <Card style={{ marginTop: 24 }}>
          <div style={{ textAlign: "center", padding: "18px 8px", color: "var(--text-secondary)" }}>
            {copy.unreadable}
          </div>
        </Card>
      </div>
    )
  }
  // The payee sees their own page as payers do, with a way to share it.
  const own = !!identity?.handle && normalizeTag(identity.handle) === packet.requesterTag
  return hasIdentity && !forceExternal && !own && !start ? (
    <SignedInRequest
      key={`${packet.requesterTag}#${fragment}`}
      packet={packet}
      standing={standing}
      node={node}
      chainIdentity={chainIdentity}
    />
  ) : (
    // Another payee starts afresh: no quote or open sheet carries over from the last one.
    <AccountlessRequest
      key={`${packet.requesterTag}#${fragment}`}
      packet={packet}
      standing={standing}
      node={node}
      chainIdentity={chainIdentity}
      signedIn={hasIdentity && !own}
      own={own}
      start={start}
      resolveRequest={resolveRequest}
      reports={reports}
    />
  )
}

/** Validate, then hand off to the existing contact send flow with the request in router state.
 *  `standing`: the packet was built here, not read from a link, so only its payee is checked. */
function SignedInRequest({
  packet,
  standing,
  node,
  chainIdentity,
}: {
  packet: RequestInlinePacket
  standing: boolean
  node: AztecNode
  chainIdentity?: ChainIdentity
}) {
  const navigate = useNavigate()
  const { pathname, hash } = useLocation()
  const { page } = useSession()
  const { analytics } = page
  const flow = useScreenFlow({ navigate, link: `${pathname}${hash}` }, (latest) =>
    openSignedInRequestFlow(
      {
        page,
        packet,
        standing,
        rollupAddress: () => rollupAddressOf(analytics, page, node, chainIdentity),
        claims: page.paidClaims,
        reports: {
          paidAnotherWay: (report, method) => reportPaidAnotherWay(page, report, method),
        },
      },
      latest,
    ),
  )
  const landing = useStore(flow.state)

  // The boot screen stays up through the hand-off to the send screen.
  if (landing.kind === "checking") return <BootSplash />
  if (landing.kind === "paid")
    return (
      <InvitationChrome page={page}>
        <div
          className="ww-invite__content ww-invite__content--landing ww-invite__content--pay"
          data-testid="request-paid"
        >
          <div className={paid.top}>
            <PaidPill label={requestPaidTitle(packet)} mine />
            <PaidClaimNote
              tag={packet.requesterTag}
              at={landing.claim.at}
              {...(landing.remind && { remind: landing.remind })}
              onRemind={flow.remind}
            />
          </div>
          <h1 className={paid.heading}>{copy.payPrivately}</h1>
          <PrivatePaymentCard
            fromLabel={copy.from}
            toLabel={copy.to}
            caption={copy.privatePayment}
            note={copy.onlyYouSee}
          />
        </div>
      </InvitationChrome>
    )
  return (
    <InvitationChrome page={page}>
      <div
        className="ww-invite__content ww-invite__content--landing ww-invite__content--pay"
        data-testid="request-problem"
      >
        <PaySummary packet={packet} />
        <p className="ww-paylink-summary__caption">
          {landing.kind === "problem"
            ? payProblemCopy(landing.problem, packet.requesterTag)
            : copy.openFailed}
        </p>
      </div>
    </InvitationChrome>
  )
}

/** The payee and amount a pay page opens with. */
function PaySummary({ packet }: { packet: RequestInlinePacket }) {
  const amountDisplay = requestAmountDisplay(packet)
  return (
    <>
      <span className="ww-invite-modal-badge">
        <Icon name="arrow-down" size={32} color="#fff" />
      </span>
      <div className="ww-paylink-summary">
        <span className="ww-paylink-summary__label">
          {fmt(copy.payTag, { tag: packet.requesterTag })}
        </span>
        {amountDisplay && (
          <span className="ww-paylink-summary__amount">{usdBalance(amountDisplay)}</span>
        )}
        {packet.note && <span className="ww-paylink-summary__note">{packet.note}</span>}
      </div>
    </>
  )
}

/** No-account surface: the requested amount over the two ways to pay it. */
/** `signedIn`: the payer has an account and picked the Ethereum route on the send sheet, so the
 *  signup option and the log-in foot make no sense; the foot offers the send sheet instead.
 *  `own`: the payee on their own page; the foot shares it. */
function AccountlessRequest({
  packet,
  standing,
  node,
  chainIdentity,
  signedIn = false,
  own = false,
  start,
  resolveRequest = resolveAccountlessRequest,
  reports,
}: {
  packet: RequestInlinePacket
  standing: boolean
  own?: boolean
  node: AztecNode
  chainIdentity?: ChainIdentity
  signedIn?: boolean
  start?: PayStart
  resolveRequest?: typeof resolveAccountlessRequest
  reports?: RequestReports
}) {
  const analytics = useAnalytics()
  const navigate = useNavigate()
  const { pathname, hash } = useLocation()
  const { page } = useSession()
  const { config } = page
  const here = `${pathname}${hash}`
  const back = useBack("/")
  const countryName = useCountryName()
  const { copied, share } = useLinkSharing(
    page,
    `${window.location.origin}${here}`,
    fmt(copy.shareTitle, { tag: packet.requesterTag }),
  )
  const [signup, setSignup] = useState(false)
  // "Pay with zk.money" asks first whether an account exists: Log in leads, Create account follows.
  const [receiving, setReceiving] = useState(false)
  const [payOpen, setPayOpen] = useState(!!start)
  // The start holds for the sheet's first showing only.
  const [opening, setOpening] = useState(start)
  const methods = usePayMethods(page, packet.payDetails)
  const { startBoot } = usePxeBoot(page)
  const flow = useScreenFlow({}, () =>
    openAccountlessRequestFlow({
      page,
      packet,
      standing,
      rollupAddress: () => rollupAddressOf(analytics, page, node, chainIdentity),
      publicClient: () =>
        createPublicClient({
          chain: config.l1Chain,
          transport: l1Transport(config),
        }) as PublicClient,
      resolveRequest,
      ...(reports && { reports }),
    }),
  )
  const state = useStore(flow.state)
  const way = useStore(flow.way)

  const amountDisplay = requestAmountDisplay(packet)
  const bucket = requestAmountBucket(packet.amountAtomic, packet.tokenDecimals ?? 6)
  const source = standing ? "pay_page" : "link"

  // The signed-in path reports its open from the contact send screen; this covers the
  // accountless surface (usually a no-op — a visitor with no account granted no consent).
  useOpened(() => {
    if (!own && !signedIn) analytics.reportLanding(standing ? "pay_page" : "request_link")
    if (!own)
      fireRequestOpened(page.platform.telemetry, source, packet.requestId, bucket, {
        tag: packet.requesterTag,
      })
  })

  const result = state.kind === "resolved" ? state.result : undefined
  const refused = state.kind === "problem" && refusesRequester(state.problem)
  // Signup returns here, where the identity branch hands the request to the send flow.
  const startSignup = () => {
    setSignup(true)
    navigate({ pathname, hash }, { replace: true, state: { next: here } })
  }

  if (signup) {
    return (
      <InvitationChrome page={page}>
        <Outlet />
      </InvitationChrome>
    )
  }

  if (receiving) {
    return (
      <InvitationChrome page={page}>
        <div className="ww-invite__content ww-invite__content--landing ww-invite__content--pay">
          <span className="ww-invite-modal-badge">
            <Icon name="arrow-down" size={32} color="#fff" />
          </span>
          <div className="ww-paylink-summary">
            <span className="ww-paylink-summary__label">
              {fmt(copy.payTag, { tag: packet.requesterTag })}
            </span>
            {amountDisplay && (
              <span className="ww-paylink-summary__amount">{usdBalance(amountDisplay)}</span>
            )}
          </div>
          <p className="ww-paylink-summary__caption">{copy.payWithZkMoney}</p>
          <div className="ww-claim-modal__actions">
            <PrimaryGradientButton
              title={copy.logIn}
              onClick={() => navigate("/enter", { state: { next: here } })}
            />
            <PrimaryGradientButton
              title={copy.createAccount}
              buttonStyle="dark"
              onClick={startSignup}
            />
          </div>
          <p className="ww-invite-modal-foot">
            <TextLink onClick={() => setReceiving(false)} inline>
              {copy.backToOptions}
            </TextLink>
          </p>
        </div>
      </InvitationChrome>
    )
  }

  if (way.step === "sent") {
    return (
      <InvitationChrome page={page}>
        <div className="ww-invite__content ww-invite__content--landing ww-invite__content--pay">
          <div className={paid.top}>
            <PaidPill label={requestPaidTitle(packet)} mine />
            <PaidClaimNote
              tag={packet.requesterTag}
              at={way.claim.at}
              {...(way.remind && { remind: way.remind })}
              onRemind={flow.remind}
            />
          </div>
          <h1 className={paid.heading}>{copy.payPrivately}</h1>
          <PrivatePaymentCard
            fromLabel={copy.from}
            toLabel={copy.to}
            caption={copy.privatePayment}
            note={copy.onlyYouSee}
          />
          {!signedIn && (
            <div className={paid.foot}>
              <PrimaryGradientButton title={copy.createAccount} onClick={startSignup} />
              <p className="ww-invite-modal-foot">
                {copy.alreadyHaveAccount}{" "}
                <button
                  type="button"
                  className="zkm-btn-reset ww-invite__link"
                  onClick={() => navigate("/enter", { state: { next: here } })}
                >
                  {copy.logIn}
                </button>
              </p>
            </div>
          )}
        </div>
      </InvitationChrome>
    )
  }

  const method = way.step === "method" ? methods.find((m) => m.id === way.method) : undefined
  if (way.step === "method" && method) {
    const ask = requestAsk(packet)
    const { report } = way
    return (
      <InvitationChrome page={page}>
        <div className="ww-invite__content ww-invite__content--landing ww-invite__content--pay">
          <PayMethodView
            mark={
              <span className="ww-invite-modal-badge">
                <Icon name="arrow-down" size={32} color="#fff" />
              </span>
            }
            amount={amountDisplay ? usdBalance(amountDisplay) : undefined}
            shown={payMethodPage(ask, method, countryName)}
            tag={packet.requesterTag}
            onBack={flow.back}
            report={
              ask.amountAtomic !== undefined && !own
                ? {
                    sending: report.kind === "sending",
                    ...(report.kind === "failed" && { failed: { error: report.error } }),
                    send: flow.sent,
                  }
                : undefined
            }
          />
        </div>
      </InvitationChrome>
    )
  }

  const externalCaption = () => {
    if (state.kind === "error") return copy.prepareFailed
    if (!result) return copy.preparing
    if (result.deployment === "expired") return copy.linkExpired
    return signedIn ? copy.publicPayment : copy.feePublicPayment
  }

  return (
    <InvitationChrome page={page}>
      <div className="ww-invite__content ww-invite__content--landing ww-invite__content--pay">
        {own && (
          <span className="ww-invite__back">
            <BackButton label={copy.back} onClick={back} />
          </span>
        )}
        <PaySummary packet={packet} />

        {state.kind === "problem" ? (
          <p className="ww-paylink-summary__caption">
            {payProblemCopy(state.problem, packet.requesterTag)}
          </p>
        ) : (
          <>
            {/* The @tag is the identity on screen but the link supplies the address — an
                unchecked @tag has to outrank the pay buttons, not sit under them. */}
            {result?.tagWarning && (
              <p className="ww-invite-modal-error" role="alert">
                {tagWarningCopy(result.tagWarning, packet.requesterTag)}
              </p>
            )}
            <p className="ww-paylink-summary__caption">
              {signedIn ? copy.feeApplies : copy.chooseHowToPay}
            </p>
            <div className="ww-paymethods">
              {!signedIn && (
                <PayOptionRow
                  recommended
                  badge={copy.free}
                  icon={<Icon name="lock-shield" size={20} color="var(--text-primary)" />}
                  title={copy.payWithZkMoney}
                  subtitle={copy.noFee}
                  onClick={() => {
                    // Both ways on from here need the PXE.
                    startBoot()
                    setReceiving(true)
                  }}
                />
              )}
              <PayOptionRow
                testId="request-pay-with-wallet"
                icon={<Icon name="wallet" size={20} color="var(--text-primary)" />}
                title={copy.payWithWallet}
                subtitle={externalCaption()}
                trailing={
                  state.kind === "loading" ? <Spinner size={16} /> : result ? undefined : <span />
                }
                disabled={!result}
                onClick={() => setPayOpen(true)}
              />
              <OtherWays methods={methods} onOpen={flow.payMethod} />
            </div>

            {state.kind === "error" &&
              (state.final !== undefined ? (
                <p className="ww-invite-modal-error" role="alert">
                  {errorMessage(state.final)}
                </p>
              ) : (
                <PrimaryGradientButton title={copy.tryAgain} onClick={flow.retry} />
              ))}
          </>
        )}

        {refused ? null : own ? (
          <>
            <p className="ww-invite-modal-foot">{copy.ownPreview}</p>
            <PrimaryGradientButton
              title={copied ? copy.copied : copy.shareLink}
              leadingIcon="share"
              buttonStyle="dark"
              onClick={() => void share()}
            />
          </>
        ) : signedIn ? (
          <p className="ww-invite-modal-foot">
            {/* Dropping the route flag re-enters the identity branch, which hands the request back
                to the send sheet with its state rebuilt from the packet. */}
            <TextLink onClick={() => navigate({ pathname, hash }, { replace: true })} inline>
              {copy.payWithZkMoneyInstead}
            </TextLink>
          </p>
        ) : (
          <p className="ww-invite-modal-foot">
            {copy.alreadyHaveAccount}{" "}
            <TextLink inline onClick={() => navigate("/enter", { state: { next: here } })}>
              {copy.logIn}
            </TextLink>
          </p>
        )}
      </div>

      {payOpen && result && (
        <ExternalWalletPayModal
          packet={packet}
          result={result}
          start={opening}
          standing={standing}
          onClose={() => {
            setOpening(undefined)
            setPayOpen(false)
          }}
          onFeeChanged={flow.retry}
          onPaid={
            own
              ? undefined
              : () =>
                  analytics.fireEvent("request_paid", {
                    source,
                    route: "ethereum",
                    amount_bucket: bucket,
                  })
          }
        />
      )}
    </InvitationChrome>
  )
}
