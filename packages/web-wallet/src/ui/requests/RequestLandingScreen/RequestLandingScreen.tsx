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
import { usePayMethods } from "@obsidion/wallet-features/flows/requests/usePayMethods"
import { requestAmountDisplay } from "@obsidion/wallet-features/flows/requests/requestLink"
import {
  cameFromPaid,
  fromPaidPath,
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

export function RequestLandingScreen(props: {
  node: AztecNode
  chainIdentity?: ChainIdentity
  start?: PayStart
  resolveRequest?: typeof resolveAccountlessRequest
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
  const { contractService } = useSession()
  const contracts = useStore(contractService, serviceStatus) === "ready"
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
  const { pathname, hash, search } = useLocation()
  const { page } = useSession()
  const { analytics } = page
  const inputs = { navigate, link: `${pathname}${hash}`, fromPaid: cameFromPaid(search) }
  const flow = useScreenFlow(inputs, (latest) =>
    openSignedInRequestFlow(
      {
        page,
        packet,
        standing,
        rollupAddress: () => rollupAddressOf(analytics, page, node, chainIdentity),
        claims: page.paidClaims,
      },
      latest,
    ),
  )
  const landing = useStore(flow.state)

  if (landing.kind === "checking") return <BootSplash />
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
  const [receiving, setReceiving] = useState(false)
  const [payOpen, setPayOpen] = useState(!!start)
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

  useOpened(() => {
    if (!own && !signedIn) analytics.reportLanding(standing ? "pay_page" : "request_link")
    if (!own)
      fireRequestOpened(page.platform.telemetry, source, packet.requestId, bucket, {
        tag: packet.requesterTag,
      })
  })

  const result = state.kind === "resolved" ? state.result : undefined
  const refused = state.kind === "problem" && refusesRequester(state.problem)
  const startSignup = (fromPaid = false) => {
    setSignup(true)
    const next = fromPaid ? fromPaidPath(pathname, hash) : here
    navigate(next, { replace: true, state: { next } })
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
              buttonStyle="secondary"
              onClick={() => startSignup()}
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
              <PrimaryGradientButton title={copy.createAccount} onClick={() => startSignup(true)} />
              <p className="ww-invite-modal-foot">
                {copy.alreadyHaveAccount}{" "}
                <TextLink
                  onClick={() =>
                    navigate("/enter", { state: { next: fromPaidPath(pathname, hash) } })
                  }
                  inline
                  gradient
                >
                  {copy.logIn}
                </TextLink>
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
              leadingIcon="arrow-square-out"
              buttonStyle="secondary"
              onClick={() => void share()}
            />
          </>
        ) : signedIn ? (
          <p className="ww-invite-modal-foot">
            <TextLink onClick={() => navigate({ pathname, hash }, { replace: true })} inline>
              {copy.payWithZkMoneyInstead}
            </TextLink>
          </p>
        ) : (
          <p className="ww-invite-modal-foot">
            {copy.alreadyHaveAccount}{" "}
            <TextLink inline gradient onClick={() => navigate("/enter", { state: { next: here } })}>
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
