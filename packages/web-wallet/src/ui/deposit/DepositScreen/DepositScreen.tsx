import { useCallback, useState } from "react"
import { useNavigate } from "react-router-dom"
import { formatUnits, type Address } from "viem"
import {
  bestEffort,
  depositsOffered,
  maximumCreditAtomic,
  maximumSendAtomic,
  maximumSendForCapacity,
  selectSipaDeposit,
  sipaSweepsReceived,
  unresolvedSendState,
  type AddressRoute,
  type SIPADepositPhase,
  type SipaDeposit,
  serviceStatus,
  settlementOf,
  type DepositTokenOption,
  type DepositTokens,
  targetEligibility,
  depositValuation,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { Icon, Spinner, TextLink } from "@obsidion/web-ds"
import paylinkCoins from "../../../assets/home/paylink-coins.webp"
import pausedCopy from "@obsidion/wallet-features/registration/registrationPaused.copy"
import { useUserFlowActive } from "@obsidion/wallet-features/flows/operations/useOperations"
import errorWords from "@obsidion/wallet-features/errorCatalog.copy"
import { useAnalytics } from "../../../lib/analytics"
import type { InvestCoin } from "@obsidion/wallet-features/flows/deposit/investDeposit"
import { coinPicked } from "@obsidion/wallet-features/flows/deposit/addMoney"
import {
  useBridgeInvested,
  useInvestCoins,
} from "@obsidion/wallet-features/flows/deposit/useInvestCoins"
import { InvestDepositSheet } from "../InvestDepositSheet/InvestDepositSheet"
import { writeClipboard } from "../../parts/hooks"
import { shortL1Addr, tokenFigure, usdFigure } from "../../parts/format"
import {
  useRegistrationEscalated,
  useTagPresentationPending,
} from "@obsidion/wallet-features/flows/registration/useRegistrationEscalated"
import { registrationDepositTarget } from "@obsidion/wallet-features/flows/registration/registrationDepositTarget"
import { settledInCoin } from "@obsidion/wallet-features/sipa/depositTarget"
import { RegistrationAskLine } from "../../registration/RegistrationAskLine/RegistrationAskLine"
import { formatDepositDue } from "@obsidion/wallet-features/registration/depositAmounts"
import { registrationOwed } from "@obsidion/wallet-features/flows/registration/openRegistration"
import {
  useOpenRegistration,
  useRegistrationTagConfirmed,
} from "@obsidion/wallet-features/flows/registration/useOpenRegistration"
import { buildErc20TransferUriWithoutAmount } from "@obsidion/wallet-features/eip681"
import { DepositFromWalletModal } from "../DepositFromWalletModal/DepositFromWalletModal"
import {
  DepositSentStatus,
  depositArrivedFigure,
  depositSentStatusSheet,
} from "../DepositSentStatus/DepositSentStatus"
import sentStatusCopy from "@obsidion/wallet-features/deposit/DepositSentStatus/DepositSentStatus.copy"
import { Modal } from "../../parts/Modal"
import { CornerButton } from "../../parts/flow/CornerButton/CornerButton"
import { DepositCoinModal, DepositTokensStatus } from "../DepositCoinModal/DepositCoinModal"
import { useDemoMode } from "../../../dev/demoFlag"
import { DepositDetailModal } from "../../parts/DepositDetailModal/DepositDetailModal"
import { useAssetUnits } from "@obsidion/wallet-features/flows/token/useAssetUnits"
import { depositUnit } from "@obsidion/wallet-features/flows/token/assetUnits"
import { sentDepositRecord } from "@obsidion/wallet-features/deposit/sentDepositRecord"
import { AddressLimitsDetail } from "../AddressLimits"
import { ADDRESS_RECHECK_NOTE, swapCapacityNote } from "@obsidion/wallet-features/limits/limitsCopy"
import { WalletAboutLimitsSheet } from "../../limits/AboutLimitsSheet"
import { InfoButton } from "../../parts/InfoButton/InfoButton"
import { sourceFromTarget } from "@obsidion/wallet-features/limits/capacitySources"
import { useTargetCapacity } from "@obsidion/wallet-features/flows/deposit/useTargetCapacity"
import { fundingCapacityView } from "@obsidion/wallet-features/limits/fundingCapacity"
import { pickAccount, savedInWallet } from "../../../session/l1Wallet"
import { useL1Wallet } from "../../../session/useL1Wallet"
import { ChangeWalletPicker } from "../ChangeWalletPicker/ChangeWalletPicker"
import { useDepositWatch } from "@obsidion/wallet-features/flows/sipa/useDepositWatch"
import { isDesktopL1SubmitActive } from "../../../platform/desktopBridge"
import { DepositPrivacyDisclaimer } from "../DepositPrivacyDisclaimer/DepositPrivacyDisclaimer"
import { BridgeInModal } from "../BridgeInModal/BridgeInModal"
import { SwitchAccountModal } from "../SwitchAccountModal/SwitchAccountModal"
import { readsBridgeFills } from "@obsidion/wallet-features/flows/bridgeFillDetectors"
import { bridgeRoutes } from "@obsidion/wallet-features/flows/deposit/bridgeChains"
import { acrossBridge } from "@obsidion/wallet-features/flows/walletChains"
import {
  DepositFlow,
  type DepositFlowNav,
  type DepositOrigin,
  type DepositFlowSheet,
} from "../DepositFlow/DepositFlow"
import { useSavedL1WalletList } from "../../../session/savedL1Wallets"
import { balanceAccount } from "@obsidion/wallet-features/deposit/coinBalance"
import { tokenName } from "@obsidion/wallet-features/token/tokenName"
import {
  DepositAddressSheet,
  LimitsRow,
  type DepositSheetPhase,
  type DepositSpottedProblem,
} from "../DepositAddressSheet/DepositAddressSheet"
import { CheckAgainPill } from "../../parts/CheckAgainPill/CheckAgainPill"
import {
  openDepositScreenFlow,
  type DepositScreenInputs,
} from "@obsidion/wallet-features/flows/deposit/depositScreenFlow"
import { depositScreenStart } from "@obsidion/wallet-features/flows/deposit/depositScreenTransition"
import {
  selectDemoAddress,
  selectDepositHold,
  selectEntrySheet,
  selectQuote,
  selectSwitch,
} from "@obsidion/wallet-features/flows/deposit/depositScreenView"
import { Opened, useOpened, useScreenFlow } from "../../parts/useScreenFlow"
import { useDepositArrivalMinutes } from "@obsidion/wallet-features/flows/deposit/useDepositArrivalMinutes"
import { useSession } from "../../../session/session"
import { reloadPage } from "../../../platform/storage/pageExit"
import { fmt, fmtNodes } from "../../../lib/fmt"
import { spottedFunds } from "@obsidion/wallet-features/deposit/DepositScreen/spottedFunds"
import depositCopy from "@obsidion/wallet-features/deposit/DepositScreen/DepositScreen.copy"
import sendCopy from "@obsidion/wallet-features/deposit/sendFromWallet.copy"
import walletSendCopy from "@obsidion/wallet-features/deposit/DepositFromWalletModal/DepositFromWalletModal.copy"
import styles from "./DepositScreen.module.css"
import type { DepositStart } from "@obsidion/wallet-features/deposit/depositStart"
import { useDepositTokensRead } from "@obsidion/wallet-features/flows/sipa/useDepositTokens"
import { depositCreditNote } from "@obsidion/wallet-features/sipa/depositCredit"
import {
  formatPublicLimit,
  usdFigureGrouped,
} from "@obsidion/wallet-features/limits/publicLimitWords"
import type { SavedL1Wallet } from "@obsidion/front-core"
import { permittedAccount } from "@obsidion/front-core"
import type { WalletKind } from "@obsidion/wallet-features/deposit/depositStart"

const SENT_ENDED: SIPADepositPhase[] = ["recoverable", "recovered"]

const MINIMUM_DEPOSIT = "$1"

const coinName = (token: DepositTokenOption) => tokenName(token.symbol)

const listed = (symbols: string[]) =>
  symbols.length < 2
    ? symbols.join("")
    : fmt(depositCopy.coinList.last, {
        rest: symbols.slice(0, -1).join(depositCopy.coinList.separator),
        last: symbols.at(-1)!,
      })

const defaultCoin = (tokens: DepositTokens) =>
  tokens.offered.find((t) => t.address === tokens.settlement.address) ?? tokens.offered[0]!

export function DepositScreen(props: DepositScreenProps) {
  const session = useSession()
  const owed = useStore(session.owedRegistration) !== null
  const open = useOpenRegistration(session)
  const known = open === null || open.stage !== undefined
  const intent = owed ? "registration" : "deposit"
  const { tokens, failed, retry } = useDepositTokensRead(session, intent)
  if (known && tokens?.offered.length) return <DepositScreenBody {...props} tokens={tokens} />
  const title = owed ? depositCopy.titleActivate : depositCopy.landing.title
  const status = (
    <DepositTokensStatus failed={failed || (!!tokens && !tokens.offered.length)} onRetry={retry} />
  )
  return (
    <DepositCoinModal title={title} status={status} onClose={props.onClose ?? props.over.onClose} />
  )
}

type DepositScreenProps = (
  | { onClose: () => void; over?: undefined }
  | {
      onClose?: undefined
      over: { saved?: SavedL1Wallet; onClose: () => void }
    }
) & {
  start?: DepositStart
}

function DepositScreenBody({
  onClose,
  over,
  tokens,
  start: given,
}: DepositScreenProps & { tokens: DepositTokens }) {
  const start = given ?? (over && { entry: { saved: over.saved } })
  const demoMode = useDemoMode()
  const analytics = useAnalytics()
  const navigate = useNavigate()
  const session = useSession()
  const assetUnits = useAssetUnits(session)
  const [investing, setInvesting] = useState<InvestCoin>()
  const handle = useStore(session.identity).value?.handle
  const claiming = useTagPresentationPending(session)
  const escalated = useRegistrationEscalated(session)
  const owedRegistration = useStore(session.owedRegistration)
  const owed = owedRegistration !== null
  const registration = owedRegistration?.needsCheck === false ? owedRegistration.record : null
  const tagConfirmed = useRegistrationTagConfirmed(session, registration)
  const { config } = session.page
  const { l1Chain, l1ChainId, l1RpcUrl } = config
  const chainName = l1Chain.name
  const l1 = useL1Wallet({ expectedChainId: l1ChainId, rpcUrl: l1RpcUrl })
  const bridgeMode = isDesktopL1SubmitActive()
  useOpened(() =>
    analytics.fireEvent("deposit_sheet_opened", owed ? { registration: true } : undefined),
  )
  const screenInputs = {} as DepositScreenInputs
  const steps = useScreenFlow(screenInputs, (latest) =>
    openDepositScreenFlow(
      {
        l1Wallet: session.page.l1Wallet,
        platform: session.page.platform,
        clock: session.page,
        records: session.sipaDeposits.view,
        passedAt: session.sipaPipeline?.passedAt,
        owed: registrationOwed(session),
        quotes: session.page.depositQuote,
        target: registrationDepositTarget(session),
        identity: session.identity,
        registrations: session.registrations,
        sipaAddresses: session.sipaAddresses,
        demoDepositAddress: session.demoDepositAddress,
        prover: session.page.prover.state,
        holds: session.unresolvedSends.view,
        initial: depositScreenStart(start, {
          picking: !onClose ? "closed" : owed ? "coin" : "privacy",
          token:
            (start?.origin?.chainId === l1ChainId &&
              tokens.offered.find((c) => c.symbol === start.origin?.symbol)) ||
            defaultCoin(tokens),
          now: session.page.now(),
        }),
      },
      latest,
    ),
  )
  const screen = useStore(steps.state)
  const opening = screen.start
  const { sheet: openSheetKind, funded, lastReadAt, readError } = screen
  const sheetOpen = openSheetKind?.kind === "address"
  const fundOpen = openSheetKind?.kind === "fund"
  const bridging = openSheetKind?.kind === "bridge"
  const sent = openSheetKind?.kind === "sent" ? openSheetKind : undefined
  const { carried, holdError, token } = screen
  const { entry } = screen
  const step = screen.awaiting ? "awaiting" : "address"

  const target = useStore(steps.target)
  const { handOut } = steps
  const handedOut = useStore(handOut.state)
  const seededAddress = opening?.address
  const heldBack = seededAddress === "creating" || seededAddress === "capped"
  const demo = selectDemoAddress(session.demoDepositAddress, screen, handle, claiming)
  const deposit = handedOut.address ?? demo
  const generating = !!handedOut.running || heldBack
  const capped = handedOut.capped || seededAddress === "capped"
  const shown = target ? target.address : deposit
  const withheld = !!shown?.withheld
  const paused = !!shown?.paused
  const sending = !!shown?.sending
  const unoffered = withheld || paused || sending
  const busy = useUserFlowActive(useSession())
  const canFund = bridgeMode || !!l1.account
  const [refreshing, setRefreshing] = useState(false)
  const [aboutLimits, setAboutLimits] = useState(start?.aboutLimits)
  const bridge = acrossBridge(config)
  const bridgeIn = useStore(session.page.bridgeInProvider, serviceStatus) === "ready"
  const savedWallets = useSavedL1WalletList(Infinity).wallets
  const holds = session.unresolvedSends
  const saved = unresolvedSendState(useStore(holds.view))
  const { records } = useStore(session.sipaDeposits.view)
  const { hold, unresolved, arrived: arrivedShown } = selectDepositHold(screen, saved, records)
  const offering = depositsOffered(hold) && !sending
  const stored = sent
    ? records.find((r) => r.sipaAddress.toLowerCase() === sent.deposit.address.toLowerCase())
    : undefined
  const shownRecord = useStore(session.sipaDeposits.view, (set) =>
    shown ? selectSipaDeposit(set, shown.address) : undefined,
  )
  const addressRecord = shownRecord
  const landed =
    addressRecord && sipaSweepsReceived(addressRecord)
      ? depositArrivedFigure(addressRecord, tokens)
      : undefined
  const clearHold = useCallback(
    (only?: { address?: string }) =>
      holds.apply({ type: "cleared", only }).then(
        () => {
          steps.holdError(false)
          steps.held(undefined)
        },
        () => steps.holdError(true),
      ),
    [holds, steps],
  )
  const coins = tokens.offered
  const investCoins = useInvestCoins(session, tokens, coins, owed || claiming)
  const investLandings = useBridgeInvested(session, investCoins, owed || claiming)
  const settlement = settlementOf(tokens, token)
  const flow = screen.picking
  const closeFlow = () => (onClose ? onClose() : steps.pick("closed"))
  const quote = steps.quote()
  const { facts, pending: quoteLoading, failed: quoteFailed } = selectQuote(useStore(quote))
  const fee = facts?.fee
  const sentFacts =
    facts && target?.fee !== undefined ? { ...facts, sweepFeeAtomic: target.fee } : facts
  const sentRecord = sent
    ? sentDepositRecord(sent.deposit, stored, l1ChainId, sentFacts, sent.at)
    : undefined

  const beginFunding = useCallback(() => {
    if (!offering || fee == null || (claiming && !target)) return
    if (shown) return steps.open({ kind: "fund" })
    if (!generating) void handOut.handOut().then((ok) => ok && steps.open({ kind: "fund" }))
  }, [offering, fee, shown, generating, handOut, claiming, target, steps])

  const switching = selectSwitch(screen, l1)
  const beginWallet = useCallback(
    (kind: WalletKind, saved?: SavedL1Wallet) => {
      if (kind === "fund" && bridgeMode) return beginFunding()
      const { account: connected, accounts } = session.page.l1Wallet.view.get()
      if (!connected) {
        steps.awaitConnect({ kind, saved })
        return void l1.connect()
      }
      if (saved && !pickAccount({ ...l1, accounts }, saved.address))
        return steps.awaitAccount({ kind, saved })
      if (kind === "fund") beginFunding()
      else steps.open({ kind: "bridge" })
    },
    [l1, bridgeMode, beginFunding, steps, session],
  )
  const beginBridge = useCallback(
    (saved?: SavedL1Wallet) => beginWallet("bridge", saved),
    [beginWallet],
  )
  const depositFee = target
    ? target.fee !== undefined
      ? formatUnits(target.fee, settlement.decimals)
      : undefined
    : fee
  const ready = !!shown && !unoffered && !generating && fee != null
  const qrToken = token.address
  const swap = token.swapped
  const route: AddressRoute = {
    kind: "deposit",
    decimals: token.decimals,
    swap,
    feeAtomic: target ? target.fee : facts?.sweepFeeAtomic,
    txAmountCap: facts?.txAmountCap,
  }
  const valuation = depositValuation(token, tokens)
  const maxSend = maximumSendAtomic(route, valuation)
  const capacity = useTargetCapacity(session, { kind: "active", token: token.settlesIn })
  const arrivalMinutes = useDepositArrivalMinutes(session)
  const now = useStore(session.page.wallClock)
  const capacityEligibility = targetEligibility(capacity, { status: "unknown" }, now)
  const capacityView = fundingCapacityView({
    eligibility: capacityEligibility,
    mode: "address",
    symbol: settlement.symbol,
    sentSymbol: token.symbol,
    exactCredit: !swap,
  })
  const capacityKnown = capacityEligibility.kind === "amount-unknown"
  const fitsNow =
    !swap && capacityKnown && !capacityEligibility.zero
      ? maximumSendForCapacity(route, capacityEligibility.snapshot.availableAtomic, valuation)
      : undefined
  const limitNow =
    capacityKnown && capacityEligibility.zero
      ? "$0"
      : fitsNow !== undefined && maxSend !== undefined && fitsNow < maxSend
      ? usdFigureGrouped(formatUnits(fitsNow, token.decimals))
      : formatPublicLimit()
  const capacityNote =
    capacityView.tone === "ok" || capacityView.tone === "checking"
      ? undefined
      : [capacityView.statusText, capacityView.detailText].filter(Boolean).join(" ")
  const held = token.symbol === settlement.symbol ? target?.held ?? 0n : 0n
  const askLeft =
    target?.ask === undefined
      ? undefined
      : held > 0n && held < target.ask
      ? target.ask - held
      : target.ask
  const depositMinimum = !target
    ? MINIMUM_DEPOSIT
    : askLeft === undefined
    ? depositCopy.quotePending
    : formatDepositDue(askLeft, settlement.decimals).replace(/\.00$/, "")
  const minimumRow = (
    <LimitsRow
      label={depositCopy.limits.minimum}
      value={depositMinimum}
      testId="deposit-minimum"
      info={
        <InfoButton
          label={depositCopy.limits.aboutLimit}
          outline
          onClick={() => setAboutLimits("limit")}
        />
      }
    />
  )
  const limitRow = (checkAgain: boolean) => (
    <LimitsRow
      label={depositCopy.limits.now}
      value={
        capacityKnown
          ? fmt(depositCopy.limits.nowValue, { limit: limitNow })
          : capacityEligibility.kind === "checking"
          ? depositCopy.quotePending
          : depositCopy.limits.unchecked
      }
      testId="deposit-limit-now"
      info={
        <InfoButton
          label={depositCopy.limits.aboutCapacity}
          testId="about-capacity-link"
          outline
          onClick={() => setAboutLimits("capacity")}
        />
      }
      action={
        checkAgain && (
          <CheckAgainPill
            clock={session.page}
            checking={capacityEligibility.kind === "checking"}
            onClick={capacity.retry}
            testId="funding-capacity-retry"
          />
        )
      }
    />
  )
  const feeRow = (
    <LimitsRow
      label={depositCopy.limits.fee}
      value={
        depositFee != null
          ? usdFigure(depositFee)
          : quoteFailed
          ? depositCopy.limits.unavailable
          : depositCopy.quotePending
      }
      testId="deposit-fee"
      info={
        <InfoButton
          label={depositCopy.limits.aboutFee}
          outline
          onClick={() => setAboutLimits("limit")}
        />
      }
      action={
        quoteFailed && (
          <TextLink testId="deposit-facts-retry" onClick={quote.refresh} inline>
            {depositCopy.limits.retry}
          </TextLink>
        )
      }
    />
  )
  const limitsDrawer = (
    <>
      {minimumRow}
      {limitRow(true)}
      {feeRow}
      <LimitsRow
        label={depositCopy.limits.arrival}
        value={
          arrivalMinutes === undefined
            ? depositCopy.limits.arrivalUnknown
            : fmt(depositCopy.limits.arrivalMinutes, { minutes: arrivalMinutes })
        }
      />
      {quoteFailed && (
        <p className="ww-deposit-sheet__fine" data-testid="deposit-fee-unavailable">
          {depositCopy.feeUnavailableNote}
        </p>
      )}
      <p
        className="ww-deposit-sheet__fine"
        data-testid={swap ? "deposit-swap-note" : "deposit-credit-note"}
      >
        {depositCreditNote(token, settlement)}
      </p>
    </>
  )
  const limitsDetails = {
    limit: (
      <AddressLimitsDetail
        symbol={token.symbol}
        decimals={token.decimals}
        checking={quoteLoading}
        maxSendAtomic={maxSend}
        maxCreditAtomic={maximumCreditAtomic(route, valuation)}
        swapInto={swap ? settlement.symbol : undefined}
      />
    ),
    capacity: (
      <>
        {swap && (
          <p className="ww-about-limits__note" data-testid="address-capacity-swap">
            {swapCapacityNote(settlement.symbol, token.symbol)}
          </p>
        )}
        <p className="ww-about-limits__note">{ADDRESS_RECHECK_NOTE}</p>
      </>
    ),
  }

  const decimals = { coin: token.decimals, settlement: settlement.decimals }

  const latestScreen: DepositScreenInputs = {
    bridgeMode,
    resume: (kind, saved) =>
      kind === "pick" ? steps.entry({ intent: "wallet" }) : beginWallet(kind, saved),
    watching: !!qrToken && !(import.meta.env.DEV && demoMode.active()),
    decimals,
    leave: () => onClose?.(),
  }
  Object.assign(screenInputs, latestScreen)
  const watched = useDepositWatch(session, (steps.watched() as Address | undefined) ?? null)

  const refresh = () => {
    if (!shown || !qrToken || refreshing) return
    setRefreshing(true)
    watched
      .read()
      .catch((e) => {
        steps.readFailed()
        console.warn("[deposit] balance read failed:", e)
      })
      .finally(() => setRefreshing(false))
  }

  const copyAddress = () => {
    if (!shown) return
    void writeClipboard(shown.address).then((ok) => ok && steps.copied())
  }
  const openSheet = (next: DepositTokenOption) => {
    if (!offering) return
    steps.coin(next.symbol)
    if (funded == null) steps.pickToken(next)
  }
  const { dropAddress } = steps
  const phase: DepositSheetPhase =
    funded != null ? "spotted" : !shown ? "creating" : step === "awaiting" ? "waiting" : "ready"
  const paymentUri =
    ready && qrToken
      ? buildErc20TransferUriWithoutAmount({
          token: qrToken,
          chainId: l1ChainId,
          to: shown.address,
        })
      : undefined
  const spottedProblem: DepositSpottedProblem | undefined =
    funded == null
      ? undefined
      : maxSend !== undefined && funded > maxSend
      ? "limit"
      : (capacityKnown && capacityEligibility.zero) || (fitsNow !== undefined && funded > fitsNow)
      ? "capacity"
      : undefined
  const targetMinimum =
    target?.floor !== undefined && target.fee !== undefined
      ? formatUnits(
          settledInCoin(
            target.floor - target.fee - held > 0n ? target.floor - target.fee - held : 0n,
            decimals,
          ),
          token.decimals,
        )
      : undefined
  const spotted =
    funded == null
      ? undefined
      : spottedFunds(coins, token, funded, addressRecord?.fundingTokenSymbol)
  const sentCoin = spotted?.coin ?? token
  const sentFunded = spotted?.funded
  const arriving =
    !sentCoin.swapped && sentFunded != null && depositFee != null
      ? tokenFigure(
          String(
            Math.max(0, Number(formatUnits(sentFunded, sentCoin.decimals)) - Number(depositFee)),
          ),
          sentCoin.symbol,
        )
      : undefined
  const bridgeRecipient = async () =>
    (shown?.address as Address | undefined) ??
    ((await handOut.handOut()) ? (handOut.state.get().address?.address as Address) : undefined)
  const canBridge = !!bridge && !!bridgeIn && !owed && !bridgeMode
  const tagLabel = handle ? `@${handle}` : depositCopy.tagFallback
  const walletLabel = l1.account
    ? fmt(depositCopy.fromWallet, {
        wallet: l1.walletName ?? depositCopy.walletFallback,
        address: shortL1Addr(l1.account),
      })
    : bridgeMode
    ? depositCopy.fromBrowser
    : depositCopy.connectWallet
  const claimingBlock = claiming && !target && owedRegistration?.needsCheck !== false && (
    <>
      <button
        type="button"
        className={`zkm-btn-reset ww-banner ww-banner--activate ${styles.claiming}`}
        data-testid="deposit-claiming"
        onClick={() => navigate(handle ? `/claim/${handle}` : "/claim")}
      >
        <span className="ww-banner__text">
          <span className="ww-banner__title">
            {owed
              ? depositCopy.claiming.checkTitle
              : fmt(depositCopy.claiming.title, { tag: tagLabel })}
          </span>
          <span className="ww-banner__body">
            {owed
              ? fmt(depositCopy.claiming.checkBody, { tag: tagLabel })
              : fmt(depositCopy.claiming.body, {
                  status: escalated ? depositCopy.claiming.slow : depositCopy.claiming.usual,
                })}
          </span>
        </span>
        <img src={paylinkCoins} alt="" />
        <span className="ww-banner__chevron">
          {owed || escalated ? (
            <Icon name="chevron-right" size={12} color="#fff" />
          ) : (
            <Spinner size={12} color="#fff" />
          )}
        </span>
      </button>
      <p className="ww-deposit__note">{fmt(depositCopy.claiming.note, { tag: tagLabel })}</p>
    </>
  )
  const holdBlock = (hold.status === "held" || hold.status === "unreadable") && (
    <div className="ww-deposit__unresolved" role="status" data-testid="deposit-send-unresolved">
      {unresolved ? (
        <>
          <b>{depositCopy.hold.waitingTitle}</b>
          <p>{fmt(depositCopy.hold.waitingBody, { address: shortL1Addr(unresolved.address) })}</p>
        </>
      ) : (
        <>
          <b>{depositCopy.hold.unreadTitle}</b>
          <p>{depositCopy.hold.unreadBody}</p>
        </>
      )}
      <p>{depositCopy.hold.paused}</p>
      {holdError && (
        <p data-testid="deposit-send-unresolved-error">{depositCopy.hold.writeFailed}</p>
      )}
      <div className="ww-deposit__unresolved-actions">
        <TextLink onClick={() => (unresolved ? navigate("/activity") : void reloadPage())} inline>
          {unresolved ? depositCopy.hold.viewActivity : depositCopy.hold.checkAgain}
        </TextLink>
        <TextLink testId="deposit-send-unresolved-restart" onClick={() => void clearHold()} inline>
          {depositCopy.hold.restart}
        </TextLink>
      </div>
    </div>
  )
  const pausedBlock = paused && (
    <div className="ww-deposit__unresolved" role="status" data-testid="deposit-paused-status">
      <b>{pausedCopy.title}</b>
      <p>{pausedCopy.notice}</p>
    </div>
  )
  const sendingBlock = sending && (
    <div className="ww-deposit__unresolved" role="status" data-testid="deposit-transfer-pending">
      <b>{walletSendCopy.stages.confirming}</b>
      <p>{depositCopy.hold.paused}</p>
    </div>
  )
  const shownCoin =
    (!owed || tagConfirmed) && !claimingBlock && !holdBlock && !pausedBlock && !sendingBlock

  type InFlow = {
    onBack: () => void
    onClose: () => void
  }
  const addressSheet = (flow?: InFlow) => (
    <DepositAddressSheet
      token={sentCoin}
      chainId={l1ChainId}
      chainName={chainName}
      phase={phase}
      address={shown?.address}
      paymentUri={paymentUri}
      publishing={!!shown?.publishing}
      withheld={withheld}
      paused={paused}
      creatingNote={capped ? errorWords["deposit.addressesPublishing"] : undefined}
      canCopy={ready}
      copied={screen.copied}
      onCopy={copyAddress}
      balance={settledInCoin(watched.balance, decimals)}
      lastReadAt={watched.readAt ?? lastReadAt}
      checking={refreshing}
      onCheck={refresh}
      funded={sentFunded}
      arriving={arriving}
      swapInto={sentCoin.swapped ? settlementOf(tokens, sentCoin) : undefined}
      limitNow={limitNow}
      limits={limitsDrawer}
      capacityNote={capacityNote}
      arrivalMinutes={arrivalMinutes}
      onPayWithWallet={
        flow || canBridge
          ? undefined
          : () => {
              steps.shut("address")
              if (!canFund) {
                steps.awaitConnect({ kind: "fund" })
                return void l1.connect()
              }
              beginFunding()
            }
      }
      walletLabel={walletLabel}
      readError={readError}
      problem={spottedProblem}
      limitLabel={formatPublicLimit()}
      arrived={landed}
      onOpenActivity={() => navigate("/activity")}
      ask={owed && <RegistrationAskLine />}
      onBack={flow?.onBack}
      onClose={() => {
        steps.shut("address")
        if (phase === "spotted") {
          flow?.onClose()
          return onClose ? onClose() : navigate("/")
        }
        if (flow) flow.onClose()
        else closeFlow()
      }}
    />
  )

  const savedName =
    entry?.saved && entry.saved.address.toLowerCase() === l1.account?.toLowerCase()
      ? entry.saved.name
      : undefined
  const fundSheet = (flow?: InFlow & { onChange?: () => void; onChangeWallet?: () => void }) =>
    fundOpen &&
    shown && (
      <DepositFromWalletModal
        l1={l1}
        walletLabel={savedName}
        deposit={shown}
        token={token}
        fee={depositFee}
        target={target?.kind}
        minimum={targetMinimum}
        valuation={valuation}
        handle={handle}
        minutes={arrivalMinutes}
        carried={carried}
        onCarry={steps.carry}
        start={opening?.fund}
        onChangeOrigin={flow?.onChange}
        onChangeWallet={flow?.onChangeWallet}
        onBack={flow?.onBack}
        onClose={flow?.onClose ?? (() => steps.shut("fund"))}
        onSent={(next) => {
          steps.open({ kind: "sent", deposit: next, at: session.page.now() })
          dropAddress()
          void bestEffort("unknown", clearHold({ address: next.address }))
        }}
        onSendFailed={() => steps.shut("sent")}
        onFeeChanged={quote.refresh}
        onApproving={(submission) =>
          holds.apply({
            type: "held",
            send: { address: shown.address, at: session.page.now(), submission },
          })
        }
        onNotApproved={(submission) =>
          void bestEffort("unknown", holds.apply({ type: "cleared", only: { submission } }))
        }
        onSendUnresolved={() => {
          steps.held({ id: "send", address: shown.address, at: session.page.now() })
          steps.shut("fund")
          dropAddress()
        }}
      />
    )
  const sentSheet = (record: SipaDeposit, onDone: () => void) =>
    SENT_ENDED.includes(record.phase) ? (
      <DepositDetailModal
        session={session}
        readsFills={readsBridgeFills(config)}
        record={record}
        unit={depositUnit(assetUnits, record)}
        onClose={onDone}
      />
    ) : (
      <Modal
        variant="bare"
        label={sentStatusCopy.label}
        className={`ww-deposit-warning ww-deposit-sheet ww-bridge-sheet ${depositSentStatusSheet}`}
        onClose={onDone}
      >
        <div className="ww-deposit-warning__close">
          <CornerButton kind="close" label={sendCopy.arrived.close} onClick={onDone} />
        </div>
        <DepositSentStatus
          record={record}
          tokens={tokens}
          l1ChainId={l1ChainId}
          l1ChainName={chainName}
          minutes={arrivalMinutes}
          onClose={onDone}
        />
      </Modal>
    )
  const otherSheets = (
    <>
      {arrivedShown && (
        <DepositDetailModal
          session={session}
          readsFills={readsBridgeFills(config)}
          record={arrivedShown}
          unit={depositUnit(assetUnits, arrivedShown)}
          onClose={() => {
            steps.arrivalClosed(arrivedShown.sipaAddress)
            void clearHold({ address: arrivedShown.sipaAddress })
          }}
        />
      )}
      {aboutLimits && (
        <WalletAboutLimitsSheet
          topic={aboutLimits}
          details={limitsDetails}
          capacity={sourceFromTarget(capacity)}
          settlementSymbol={settlement.symbol}
          onClose={() => setAboutLimits(undefined)}
        />
      )}
    </>
  )
  const sheets = (
    <>
      {sheetOpen && addressSheet()}
      {fundSheet()}
      {sentRecord &&
        (target ? (
          <DepositDetailModal
            session={session}
            readsFills={readsBridgeFills(config)}
            record={sentRecord}
            unit={depositUnit(assetUnits, sentRecord)}
            onClose={() => {
              steps.shut("sent")
              if (onClose) onClose()
              else navigate("/")
            }}
          />
        ) : (
          sentSheet(sentRecord, () => steps.shut("sent"))
        ))}
      {otherSheets}
    </>
  )

  const symbols = listed(coins.map((coin) => coin.symbol))
  const flowStep =
    !sheetOpen && !fundOpen && !sentRecord && !arrivedShown && !aboutLimits ? flow : "closed"
  const bridgeSheet = (flow?: InFlow & { nav: DepositFlowNav }) =>
    bridging &&
    bridge &&
    bridgeIn && (
      <BridgeInModal
        bridge={bridge}
        depositMinutes={arrivalMinutes}
        account={l1.account}
        l1={l1}
        walletName={l1.walletName ?? sendCopy.walletFallback}
        walletLabel={savedName}
        handle={handle}
        l1ChainId={l1ChainId}
        l1ChainName={chainName}
        coins={coins}
        invested={investLandings}
        carried={carried}
        onCarry={steps.carry}
        recipient={bridgeRecipient}
        start={opening?.bridge}
        onSent={dropAddress}
        onRetry={() => {
          steps.shut("bridge")
          if (flow) flow.nav.restart()
          else steps.pick("coin")
        }}
        origin={flow?.nav.origin}
        onEthereum={() => {
          steps.shut("bridge")
          if (flow) flow.nav.restart()
          else beginFunding()
        }}
        onChangeOrigin={flow?.nav.change}
        onChangeWallet={flow?.nav.changeWallet}
        onBack={flow?.onBack}
        onClose={flow?.onClose ?? (() => steps.shut("bridge"))}
      />
    )
  const switchSheet = (flow?: InFlow) =>
    switching &&
    l1.account && (
      <SwitchAccountModal
        walletName={l1.walletName ?? switching.saved.name ?? sendCopy.walletFallback}
        saved={switching.saved.address}
        connected={l1.account}
        onUseConnected={() => {
          steps.dropAccount()
          if (switching.kind === "fund") beginFunding()
          else steps.open({ kind: "bridge" })
        }}
        onBack={flow?.onBack}
        onClose={flow?.onClose ?? (() => steps.dropAccount())}
      />
    )
  const flowModals = (
    <>
      {bridgeSheet()}
      {switchSheet()}
      {flowStep === "privacy" && (
        <DepositPrivacyDisclaimer
          rows={
            <>
              {feeRow}
              {minimumRow}
              {limitRow(false)}
            </>
          }
          onContinue={() => steps.pick("coin")}
          onClose={closeFlow}
        />
      )}
      {flowStep === "coin" && (
        <DepositCoinModal
          title={owed ? depositCopy.titleActivate : depositCopy.landing.title}
          subtitle={owed ? undefined : fmt(depositCopy.coinSubtitle, { chain: chainName })}
          coins={coins}
          coinName={coinName}
          token={token}
          onPick={steps.pickToken}
          rows={
            owed && (
              <>
                {feeRow}
                {minimumRow}
              </>
            )
          }
          note={
            !owed && (
              <>
                {fmt(depositCopy.coinNote.only, { symbols, chain: chainName })}
                {canBridge && (
                  <>
                    {" "}
                    {fmtNodes(depositCopy.coinNote.otherChain, {
                      link: (
                        <TextLink
                          onClick={() => {
                            steps.pick("closed")
                            beginBridge()
                          }}
                          inline
                        >
                          {depositCopy.coinNote.bridgeIn}
                        </TextLink>
                      ),
                    })}
                  </>
                )}
              </>
            )
          }
          footer={
            canBridge && (
              <TextLink
                testId="deposit-bridge-link"
                onClick={() => {
                  steps.pick("closed")
                  beginBridge()
                }}
                inline
              >
                {depositCopy.coinNote.bridgeInWallet}
              </TextLink>
            )
          }
          status={claimingBlock || holdBlock || pausedBlock || sendingBlock || undefined}
          canContinue={shownCoin && offering && !(busy && !shown)}
          onContinue={() => openSheet(token)}
          onClose={closeFlow}
        />
      )}
    </>
  )

  if (onClose)
    return (
      <>
        {flowModals}
        {aboutLimits ? otherSheets : sheets}
      </>
    )

  const closeEntry = steps.close
  const entrySheet = (nav: DepositFlowNav): DepositFlowSheet | undefined => {
    const inFlow = (onBack: () => void) => ({ onBack, onClose: closeEntry })
    const onL1 = (next: DepositOrigin) => next.chainId === l1ChainId
    const closeAddress = () => steps.shut("address")
    const top = selectEntrySheet(screen, l1)
    switch (top?.kind) {
      case "sent":
        return sentRecord && { key: "sent", node: sentSheet(sentRecord, closeEntry) }
      case "switch":
        return { key: "switch", node: switchSheet(inFlow(steps.dropAccount)) }
      case "fund": {
        const node = fundSheet({
          ...inFlow(() => steps.shut("fund")),
          onChange: nav.change,
          onChangeWallet: nav.changeWallet,
        })
        return node
          ? {
              key: "fund",
              node,
              onOrigin: (next) => {
                if (onL1(next)) return "kept"
                if (!l1.account || !bridge || !bridgeIn) {
                  steps.shut("fund")
                  return "closed"
                }
                steps.open({ kind: "bridge" })
                return "kept"
              },
            }
          : undefined
      }
      case "address":
        return {
          key: "address",
          node: addressSheet(inFlow(closeAddress)),
          onOrigin: (next) => {
            const coin = onL1(next) && coins.find((c) => c.symbol === next.symbol)
            if (coin) {
              openSheet(coin)
              return "kept"
            }
            closeAddress()
            return "closed"
          },
        }
      case "bridge": {
        const node = bridgeSheet({ ...inFlow(() => steps.shut("bridge")), nav })
        return node
          ? {
              key: "bridge",
              node,
              onOrigin: (next) => {
                if (!onL1(next)) return "kept"
                if (!offering || !shown || fee == null || (claiming && !target)) {
                  steps.shut("bridge")
                  return "closed"
                }
                steps.open({ kind: "fund" })
                return "kept"
              },
            }
          : undefined
      }
    }
    return undefined
  }

  const flowModal = entry && (
    <DepositFlow
      l1ChainId={l1ChainId}
      chainName={chainName}
      coins={coins}
      investCoins={investCoins.map(({ coin }) => coin)}
      onInvestCoin={(coin) => {
        setInvesting(investCoins.find((c) => c.coin.symbol === coin.symbol))
        closeEntry()
      }}
      onCoinPicked={(chainId, symbol) =>
        analytics.fireEvent(
          "deposit_coin_picked",
          coinPicked({ chainId, symbol }, l1ChainId, investCoins),
        )
      }
      token={token}
      onPickToken={steps.pickToken}
      onConnect={bridgeMode || l1.account ? undefined : () => void l1.connect()}
      routes={canBridge && bridge ? bridgeRoutes(bridge, coins, { invested: investLandings }) : []}
      steps={opening?.steps}
      startChainId={opening?.origin?.chainId}
      startSymbol={opening?.origin?.symbol}
      saved={entry.saved}
      wallet={
        l1.account
          ? {
              name: savedName ?? l1.walletName ?? sendCopy.walletFallback,
              address: shortL1Addr(l1.account),
            }
          : undefined
      }
      walletChainId={
        l1.account &&
        (!entry.saved || entry.saved.address.toLowerCase() === l1.account.toLowerCase())
          ? l1.chainId ?? undefined
          : undefined
      }
      account={balanceAccount(entry.saved, l1.account)}
      intent={entry.intent}
      fundReady={fee != null && !(claiming && !target) && !unoffered}
      addressReady={!(busy && !shown)}
      status={claimingBlock || holdBlock || pausedBlock || sendingBlock || undefined}
      privacyRows={
        <>
          {feeRow}
          {minimumRow}
          {limitRow(false)}
        </>
      }
      onAddress={() => openSheet(token)}
      onWallet={beginWallet}
      sheet={entrySheet}
      walletPicker={
        bridgeMode
          ? undefined
          : (done) => (
              <ChangeWalletPicker
                l1={l1}
                saved={savedWallets}
                onSaved={(saved) => {
                  done()
                  steps.sender(saved)
                  if (permittedAccount(l1.accounts, saved.address))
                    return void pickAccount(l1, saved.address)
                  const inWallet = !!l1.account && savedInWallet(saved.entry, l1.walletName)
                  if (inWallet) void l1.switchAccount(saved.address)
                  else l1.connectAnother()
                  steps.awaitAccount({ kind: fundOpen ? "fund" : "bridge", saved })
                }}
                onPicked={(changed) => {
                  steps.sender(
                    changed
                      ? undefined
                      : savedWallets.find(
                          (w) => w.address.toLowerCase() === l1.account?.toLowerCase(),
                        ),
                  )
                  done()
                }}
              />
            )
      }
      onClose={closeEntry}
    />
  )

  const investSheet = investing && (
    <InvestDepositSheet
      asset={investing.asset}
      coin={investing.coin}
      onClose={() => setInvesting(undefined)}
    />
  )

  return (
    <>
      {flowModal || investSheet || <Opened fire={over.onClose} />}
      {otherSheets}
    </>
  )
}
