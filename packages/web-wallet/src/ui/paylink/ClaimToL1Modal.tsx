import { errorMessage } from "../../errors/catalog"
import { Modal } from "../parts/Modal"
import { useMemo, useRef, useState } from "react"
import { formatUnits, getAddress, isAddress, parseUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { bestEffort } from "@obsidion/core/errors"
import {
  ACROSS_INPUT_DECIMALS,
  fasterBurnCharge,
  type SavedL1Wallet,
  swapFloorAtomic,
  withdrawalFeeDisplay,
} from "@obsidion/front-core"
import { actionFailed } from "@obsidion/wallet-features/failureCode"
import { useLookup, useStore } from "@obsidion/front-core/react"
import { useOptionalStore } from "@obsidion/wallet-features/flows/useOptionalStore"
import { isPasskeyCancelled } from "@obsidion/passkey-web"
import { GradientText, Icon, PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"
import ethIcon from "../../assets/deposit/ethereum.webp"
import { useAnalytics } from "../../lib/analytics"
import { isDesktopL1SubmitActive } from "../../platform/desktopBridge"
import { usdFigure, shortL1Addr, tokenAtomicFloor } from "../parts/format"
import { useProvingOutcome } from "../parts/hooks"
import { useScreenFlow } from "../parts/useScreenFlow"
import { ScreeningNotice, useScreenedAddress } from "../parts/screening"
import { useL1Wallet } from "../../session/useL1Wallet"
import { useSession, useOpenSession } from "../../session/session"
import { useSavedL1Wallets } from "../../session/savedL1Wallets"
import { WithdrawalAssetPicker } from "../withdraw/WithdrawalAssetPicker"
import { FASTER_BLOCKED_COPY, SpeedRow } from "../withdraw/speedChoice"
import {
  useSpeedChoice,
  useSpeedOutcome,
} from "@obsidion/wallet-features/flows/withdraw/useSpeedChoice"
import {
  withdrawalReceiveAsset,
  type WithdrawalReceiveAsset,
} from "@obsidion/wallet-features/withdraw/withdrawAssets"
import { receiveAssetIcon } from "../withdraw/withdrawAssetIcons/withdrawAssetIcons"
import { tokenLabel } from "@obsidion/wallet-features/format"
import type { WithdrawStage } from "@obsidion/wallet-features/flows/withdraw/withdrawGateway"
import { useSwapSimulation, WithdrawalEstimate } from "../withdraw/withdrawQuote"
import quoteCopy from "@obsidion/wallet-features/withdraw/withdrawQuote.copy"
import type { PaymentLink } from "@obsidion/wallet-features/paylink/types"
import { closedLinkMessage } from "@obsidion/wallet-features/paylink/claimWindow"
import {
  useCurrentOperation,
  useUserFlowActive,
} from "@obsidion/wallet-features/flows/operations/useOperations"
import { busyLabelOf } from "@obsidion/wallet-features/operations/operationCopy"
import { OperationHandOff } from "../operations/OperationHandOff/OperationHandOff"
import { LocalPasskeyHint } from "../identity/LocalPasskeyHint/LocalPasskeyHint"
import { Warning } from "../parts/Warning"
import { breakdown, FeeInfoButton } from "../parts/FeeBreakdown/FeeBreakdown"
import { AcrossTerms } from "../parts/AcrossTerms/AcrossTerms"
import { useAcrossTerms } from "@obsidion/wallet-features/flows/useAcrossTerms"
import { LimitReason } from "../limits/publicLimit"
import {
  withdrawalLimitProblem,
  withdrawalLimitRefusal,
} from "@obsidion/wallet-features/limits/withdrawalLimit"
import { useTxAmountCap } from "@obsidion/wallet-features/flows/token/useTxAmountCap"
import { ChainIcon } from "../parts/ChainIcon/ChainIcon"
import { PickerList } from "../parts/PickerList/PickerList"
import { AssetPicker } from "../withdraw/WithdrawalAssetPicker"
import type { ClaimToL1Choice } from "@obsidion/wallet-features/flows/paylink/claimFlow"
import claimCopy from "@obsidion/wallet-features/paylink/ClaimToL1Modal/ClaimToL1Modal.copy"
import withdrawCopy from "@obsidion/wallet-features/withdraw/WithdrawFlow/WithdrawFlow.copy"
import chainsCopy from "@obsidion/wallet-features/chains.copy"
import { fmt } from "../../lib/fmt"
import type { BridgeOutChoice } from "@obsidion/wallet-features/flows/withdraw/bridgeOut"
import type { BridgeOutChain } from "@obsidion/wallet-features/flows/withdraw/bridgeOutQuote"
import { openClaimRouteFlow } from "@obsidion/wallet-features/flows/paylink/claimRouteFlow"
import {
  claimBridgeChoice,
  claimBridgeCovers,
  selectClaimBridge,
} from "@obsidion/wallet-features/flows/paylink/claimBridgeView"

const NO_ROUTES: readonly BridgeOutChain[] = []

/** How deep each phase sits, so a step back swaps the other way. */
const PHASE_DEPTH = { recipient: 0, confirm: 1, working: 2 } as const

/**
 * Claim a paylink straight to an external Ethereum wallet: the address form (connected wallet,
 * saved, or pasted) with the output asset and the fee breakdown, a review sheet, then the burn. The
 * amount is the whole escrow, so there is no amount step; the fee comes out of it, and a link over
 * the per-withdrawal limit is refused rather than split. The passkey ceremony is the last beat
 * needing the user: past it `OperationHandOff` hands the burn to the bell. A visitor signs no
 * passkey, so theirs hands off once the proof starts.
 */
export function ClaimToL1Modal({
  link,
  ready,
  onClose,
  onBack,
  onHandOff,
  onConfirm,
  onClaimInstead,
  offersSpeed = false,
  linkRecovers = false,
}: {
  link: PaymentLink
  /** The wallet can sign — the confirm CTA waits on it. */
  ready: boolean
  onClose: () => void
  /** Back from the address form, to the sheet that opened this one. */
  onBack?: () => void
  /**
   * The burn went to the bell: the caller leaves this surface (transfers navigate away; the Home
   * prompt closes).
   */
  onHandOff: () => void
  /** Run the burn; the caller owns the promise so it outlives this modal. Resolves once mined. */
  onConfirm: (choice: ClaimToL1Choice, onStage: (stage: WithdrawStage) => void) => Promise<unknown>
  /** The fee-free route: claim into a zk.money account instead. */
  onClaimInstead?: () => void
  /** Prices the faster option; without it the review offers no speed choice. */
  offersSpeed?: boolean
  /** A visitor's claim: the link's key recovers a swapped or bridged one until it is released. */
  linkRecovers?: boolean
}) {
  const analytics = useAnalytics()
  const txAmountCap = useTxAmountCap(useSession())
  const busy = useUserFlowActive(useSession())
  const acrossTerms = useAcrossTerms(useSession())
  const busyLabel = busyLabelOf(useCurrentOperation(useOpenSession()))
  const { page } = useSession()
  const { config, chain } = page
  const l1 = useL1Wallet({ expectedChainId: config.l1ChainId, rpcUrl: config.l1RpcUrl })
  const saved = useSavedL1Wallets()
  const [recipient, setRecipient] = useState("")
  const [walletName, setWalletName] = useState("")
  const routeFlow = useScreenFlow({}, () => openClaimRouteFlow({ quotes: page.bridgeOutQuote }))
  const routeState = useStore(routeFlow.state)
  const { route } = routeState
  // The bridge burns DAI to its escrow, so the Ethereum route's asset plays no part there.
  const receiveAsset: WithdrawalReceiveAsset = route.kind === "ethereum" ? route.asset : "DAI"
  const [phase, setPhase] = useState<keyof typeof PHASE_DEPTH>("recipient")
  /** The confirm's fresh bridge quote came back worse: the review shows it. */
  const [repriced, setRepriced] = useState(false)
  const left = useRef(false)
  const submitting = useRef(false)
  // Another chain: the leg is planned at the burn.
  const routesRead = useLookup(link.tokenAddress || undefined, page.bridgeOutRoutes, {
    delayMs: 0,
  })
  const routes = routesRead.status === "answered" ? routesRead.value : NO_ROUTES
  const [choosingChain, setChoosingChain] = useState(false)
  const valid = isAddress(recipient)
  // A bridge's recipient is screened on the chain it lands on.
  const { screener, verdict, cleared, rescreen } = useScreenedAddress(
    valid ? getAddress(recipient) : null,
    { chainId: route.kind === "bridge" ? route.chainId : undefined, debounceMs: 300 },
  )

  const outcome = useProvingOutcome("paylink-claim-l1")

  // No amount until the escrow note is read; the burn cannot be priced before then.
  const amountAtomic = link.amount ? parseUnits(link.amount, DEFAULT_DECIMALS) : undefined
  // The burn spends the whole escrow, so that is the withdrawal the limit counts.
  const limitProblem =
    amountAtomic !== undefined ? withdrawalLimitProblem(amountAtomic, txAmountCap) : undefined
  const overLimit = limitProblem !== undefined
  const receiveOption = withdrawalReceiveAsset(receiveAsset)
  const payout =
    route.kind === "bridge" ? { coin: route.token, bridged: true } : { coin: route.asset }
  const speedChoice = useSpeedChoice(useSession(), {
    active: offersSpeed && phase !== "recipient",
    charge: (offer) => fasterBurnCharge(offer, payout),
    amount: amountAtomic,
  })
  const bridgeTip = speedChoice.pricedTip
  const offered =
    route.kind === "bridge" ? routes.find((r) => r.chain.chainId === route.chainId) : undefined
  const bridgeChainId = offered && route.kind === "bridge" ? route.chainId : undefined
  const bridgeToken = offered && route.kind === "bridge" ? route.token : undefined
  const bridgeAsk = useMemo(
    () =>
      offered && bridgeChainId !== undefined && bridgeToken && amountAtomic !== undefined
        ? {
            provider: offered.provider,
            l2Token: offered.l2Token,
            chainId: bridgeChainId,
            token: bridgeToken,
            amount: amountAtomic,
            proverTip: bridgeTip,
          }
        : undefined,
    [offered, bridgeChainId, bridgeToken, amountAtomic, bridgeTip],
  )
  const bridgeRead = useOptionalStore(bridgeAsk ? routeFlow.quote(bridgeAsk) : undefined, undefined)
  const bridge = selectClaimBridge(routeState, routes, amountAtomic, bridgeRead)
  const landing = bridge?.route.tokens.find((t) => t.symbol === bridge.token)
  const bridgeLabel = landing ? tokenLabel(landing) : bridge?.token ?? ""
  const quote = useSwapSimulation({
    receiveAsset,
    amountAtomic,
    recipient: valid ? getAddress(recipient) : undefined,
    network: config.network,
    sourceKey: link.tokenAddress ?? null,
    executor: link.tokenAddress ? chain.paylinkExecutor(link.tokenAddress) : null,
    proverTip: speedChoice.pricedTip,
  })
  // What the link's own deployment can pay out, which the claim burns on.
  const sourceRead = useOptionalStore(
    link.tokenAddress ? chain.paylinkTuple(link.tokenAddress) : undefined,
    undefined,
  )
  const sourceTuple = sourceRead?.status === "ready" ? sourceRead.value : null
  // Judged only on a priced fee: an unread one blocks Confirm on its own.
  const speedOutcome = useSpeedOutcome(
    speedChoice,
    bridge
      ? speedChoice.offer && claimBridgeCovers(bridge, amountAtomic, speedChoice.offer.proverTip)
      : speedChoice.offer && quote.fee
      ? amountAtomic !== undefined &&
        amountAtomic > quote.fee.floorAtomic - quote.fee.proverTip + speedChoice.offer.proverTip
      : undefined,
    FASTER_BLOCKED_COPY,
  )
  const { proverTip } = speedOutcome
  const swapMinimumAtomic = swapFloorAtomic(quote)
  const belowSwapFloor =
    !bridge &&
    !receiveOption.direct &&
    amountAtomic !== undefined &&
    amountAtomic <= swapMinimumAtomic
  const swapCommit =
    !receiveOption.direct && quote.status === "ready" && quote.fee ? quote.estimate : undefined
  const bridgeChoice = bridge && claimBridgeChoice(bridge, proverTip)
  const confirmable = bridge
    ? !!bridgeChoice
    : (receiveOption.direct || swapCommit !== undefined) && quote.fee?.proverTip === proverTip

  const leave = () => {
    left.current = true
    outcome.finish()
    onHandOff()
  }

  const run = async () => {
    if (
      !ready ||
      belowSwapFloor ||
      !confirmable ||
      !valid ||
      !cleared ||
      link.status !== "unclaimed" ||
      !amountAtomic ||
      overLimit ||
      directFeeUnknown ||
      belowDirectFloor ||
      (!!bridge && !acrossTerms.accepted) ||
      submitting.current
    )
      return
    submitting.current = true
    if (bridge) void acrossTerms.save()
    outcome.start("building")
    setPhase("working")
    setRepriced(false)
    try {
      const bridgeQuote =
        bridgeChoice && bridgeAsk
          ? await routeFlow.sendable(
              { ...bridgeAsk, proverTip: bridgeChoice.proverTip },
              bridgeChoice.quote,
            )
          : undefined
      if (bridgeChoice && !bridgeQuote) {
        outcome.cancel()
        setRepriced(true)
        setPhase("confirm")
        return
      }
      await onConfirm(
        {
          recipient: getAddress(recipient),
          screener,
          walletName: name,
          receiveAsset,
          quote: swapCommit,
          proverTip: bridgeChoice?.proverTip ?? proverTip,
          bridge: bridgeChoice &&
            bridgeQuote && {
              chain: bridgeChoice.chain,
              token: bridgeChoice.token,
              quote: bridgeQuote,
            },
        },
        (s) => outcome.updateStage(s),
      )
      outcome.finish()
      // A confirm that ran no operation (the claim was already running) has nothing to hand off.
      if (!left.current) onClose()
    } catch (e) {
      const userCancelled = isPasskeyCancelled(e)
      if (!userCancelled) actionFailed(analytics.fireEvent, "paylink:claim-l1", e)
      // Past the hand-off the caller's own surface reports the failure.
      if (left.current) return
      if (userCancelled) {
        outcome.cancel()
        setPhase("confirm")
        return
      }
      outcome.finish()
      page.platform.errors.report(e, "paylink:claim-l1")
      setPhase("confirm")
    } finally {
      submitting.current = false
    }
  }
  // No dismissing mid-burn: the record is already seeded and the proof cannot be abandoned safely.
  const dismiss = () => {
    if (phase !== "working") onClose()
  }
  const backToForm = () => {
    setRepriced(false)
    setPhase("recipient")
  }

  const paste = () =>
    void bestEffort(
      "unknown",
      navigator.clipboard.readText().then((text) => setRecipient(text.trim())),
    )
  const pick = (w: SavedL1Wallet) => {
    setRecipient(w.address)
    setWalletName(w.name ?? "")
  }

  const name = walletName.trim() || undefined
  const destination = valid
    ? name
      ? `${name} · ${shortL1Addr(recipient)}`
      : shortL1Addr(recipient)
    : ""

  const directFeeAtomic = receiveOption.direct && !bridge ? quote.fee?.floorAtomic : undefined
  // The direct route cannot be confirmed before its fee is priced.
  const directFeeUnknown = !bridge && receiveOption.direct && directFeeAtomic === undefined
  // The direct route's counterpart of `belowSwapFloor`.
  const belowDirectFloor =
    !bridge &&
    receiveOption.direct &&
    amountAtomic !== undefined &&
    directFeeAtomic !== undefined &&
    amountAtomic <= directFeeAtomic
  // What the direct route pays out.
  const received =
    amountAtomic !== undefined && directFeeAtomic !== undefined && amountAtomic > directFeeAtomic
      ? amountAtomic - directFeeAtomic
      : 0n
  const fee = bridge
    ? bridge.feeAtomic !== undefined
      ? formatUnits(bridge.feeAtomic, DEFAULT_DECIMALS)
      : undefined
    : withdrawalFeeDisplay(quote)
  // A bridge's fee names Across's cut, as the withdrawal's review does.
  const fb = withdrawCopy.review.feeBreakdown
  const feeRows =
    bridge?.quote && bridge.feeAtomic !== undefined
      ? breakdown(
          fb.withdrawal,
          bridge.feeAtomic,
          [
            [
              fb.bridge,
              bridge.quote.acrossFee * 10n ** BigInt(DEFAULT_DECIMALS - ACROSS_INPUT_DECIMALS),
            ],
            [fb.fast, bridge.quote.proverTip],
          ],
          DEFAULT_DECIMALS,
        )
      : undefined
  let confirmTitle: string = claimCopy.confirm.claim
  // The direct route waits on its fee; a read that failed for good says so through the fee copy instead of waiting.
  const directFeePending = directFeeUnknown && quote.status !== "unavailable"
  if (!ready || !amountAtomic || directFeePending) confirmTitle = claimCopy.confirm.connecting
  if (busy) confirmTitle = busyLabel
  const limitNotice = limitProblem && (
    <LimitReason reason={errorMessage(withdrawalLimitRefusal(limitProblem, "link"))} />
  )

  const facts = (
    <div className="ww-deposit__facts">
      {bridge ? (
        <div className="ww-deposit__fact">
          <span>{claimCopy.youReceive}</span>
          <b data-testid="claim-bridge-receive">
            {bridge.quote
              ? fmt(claimCopy.bridgeReceive, {
                  amount: tokenAtomicFloor(bridge.quote.minReceived, bridgeLabel, bridge.decimals),
                })
              : bridge.failed
              ? claimCopy.quoteFailed
              : claimCopy.quoting}
          </b>
        </div>
      ) : receiveOption.direct ? (
        <div className="ww-deposit__fact">
          <span>{claimCopy.youReceive}</span>
          <b>
            {amountAtomic && directFeeAtomic !== undefined
              ? usdFigure(formatUnits(received, DEFAULT_DECIMALS))
              : "--"}
          </b>
        </div>
      ) : (
        <WithdrawalEstimate receiveAsset={receiveAsset} state={quote} />
      )}
      {link.memo && (
        <div className="ww-deposit__fact">
          <span>{claimCopy.note}</span>
          <b>{link.memo}</b>
        </div>
      )}
      {phase === "confirm" && (
        <div className="ww-deposit__fact">
          <span>{claimCopy.to}</span>
          <b>{destination}</b>
        </div>
      )}
      {phase === "recipient" && bridge ? (
        <AssetPicker
          label={claimCopy.token}
          value={bridge.token}
          options={bridge.route.tokens.map((t) => ({
            ...withdrawalReceiveAsset(t.symbol),
            label: tokenLabel(t),
          }))}
          onChange={(token) =>
            routeFlow.choose({
              kind: "bridge",
              chainId: bridge.route.chain.chainId,
              token: token as BridgeOutChoice["token"],
            })
          }
        />
      ) : phase === "recipient" ? (
        <WithdrawalAssetPicker
          label={claimCopy.token}
          tuple={sourceTuple}
          value={receiveAsset}
          onChange={(asset) => routeFlow.choose({ kind: "ethereum", asset })}
        />
      ) : (
        <div className="ww-deposit__fact">
          <span>{claimCopy.token}</span>
          <b>
            <img
              src={receiveAssetIcon(bridge ? bridge.token : receiveOption.id)}
              alt=""
              width={16}
              height={16}
            />
            {bridge ? bridgeLabel : receiveOption.symbol}
          </b>
        </div>
      )}
      <div className="ww-deposit__fact">
        <span>{claimCopy.network}</span>
        {phase === "recipient" && routes.length > 0 ? (
          <button
            type="button"
            className="zkm-btn-reset ww-deposit__pill"
            data-testid="claim-network"
            onClick={() => setChoosingChain(true)}
          >
            {bridge ? (
              <ChainIcon
                chainId={bridge.route.chain.chainId}
                name={bridge.route.chain.name}
                size={16}
              />
            ) : (
              <img src={ethIcon} alt="" width={16} height={16} />
            )}
            {bridge?.route.chain.name ?? chainsCopy.ethereum}
            <Icon name="chevron-down" size={16} />
          </button>
        ) : (
          <b>
            <img src={ethIcon} alt="" width={16} height={16} />
            {bridge?.route.chain.name ?? chainsCopy.ethereum}
          </b>
        )}
      </div>
      <hr className="ww-divider" />
      {phase === "confirm" && (
        <SpeedRow
          choice={speedChoice}
          outcome={speedOutcome}
          // A bridge's ETA is the whole trip: the release, then the bridge's leg.
          afterSeconds={offered ? offered.chain.etaMinutes * 60 : undefined}
        />
      )}
      <div className="ww-deposit__fact">
        <span>
          {claimCopy.networkFee}
          {fee && feeRows && feeRows.length > 1 && (
            <FeeInfoButton rows={feeRows} total={usdFigure(fee)} testId="claim-fee-info" />
          )}
        </span>
        <b>{fee ? usdFigure(fee) : "--"}</b>
      </div>
      {receiveOption.direct && quote.status === "unavailable" && (
        <Warning title={quoteCopy.feeUnavailable} />
      )}
      {phase === "confirm" && repriced && (
        <Warning title={withdrawCopy.review.feeChanged} testId="claim-fee-changed" />
      )}
    </div>
  )

  return (
    <Modal
      variant="bare"
      label={claimCopy.title}
      className="ww-deposit-warning ww-fund"
      step={phase}
      stepDepth={PHASE_DEPTH[phase]}
      onClose={phase === "working" ? undefined : dismiss}
    >
      {phase !== "working" && (
        <>
          {(phase === "confirm" || onBack) && (
            <div className="ww-deposit-warning__back">
              <TopNavIconButton
                variant="sheet"
                icon="arrow-left"
                ariaLabel={claimCopy.back}
                onClick={phase === "confirm" ? backToForm : onBack!}
              />
            </div>
          )}
          <div className="ww-deposit-warning__close">
            <TopNavIconButton
              variant="sheet"
              icon="x"
              ariaLabel={claimCopy.close}
              onClick={dismiss}
            />
          </div>
          <span className="ww-deposit__connect-icon">
            <Icon name="coins" size={24} color="#fff" />
          </span>
          <GradientText size={24} weight={700}>
            {phase === "confirm"
              ? claimCopy.review
              : bridge
              ? fmt(claimCopy.bridgeTitle, { chain: bridge.route.chain.name })
              : claimCopy.title}
          </GradientText>
        </>
      )}

      {phase === "recipient" && choosingChain && (
        <PickerList
          searchLabel={claimCopy.searchChains}
          section={claimCopy.chainsSection}
          selected={String(bridge?.route.chain.chainId ?? config.l1ChainId)}
          items={[
            {
              id: String(config.l1ChainId),
              icon: <ChainIcon chainId={config.l1ChainId} name={chainsCopy.ethereum} size={40} />,
              title: chainsCopy.ethereum,
              detail: claimCopy.directDetail,
            },
            ...routes.map(({ chain }) => ({
              id: String(chain.chainId),
              icon: <ChainIcon chainId={chain.chainId} name={chain.name} size={40} />,
              title: chain.name,
            })),
          ]}
          onPick={(id) => {
            const next = routes.find((r) => r.chain.chainId === Number(id))
            const token = next?.tokens[0]?.symbol
            if (next && token)
              routeFlow.choose({ kind: "bridge", chainId: next.chain.chainId, token })
            else if (route.kind === "bridge") routeFlow.choose({ kind: "ethereum", asset: "DAI" })
            setChoosingChain(false)
          }}
        />
      )}

      {phase === "recipient" && !choosingChain && (
        <>
          <div className="ww-fund__fields">
            <div className="ww-withdraw__field">
              <span>{claimCopy.claimManually}</span>
              <label className="ww-withdraw__box zkm-field-focus">
                <input
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  aria-label={claimCopy.claimManually}
                  placeholder={claimCopy.pasteAddress}
                  spellCheck={false}
                  value={recipient}
                  onChange={(e) => {
                    setRecipient(e.target.value)
                    setWalletName("")
                  }}
                />
                {recipient ? (
                  <button
                    type="button"
                    className="zkm-btn-reset ww-withdraw__clear"
                    aria-label={claimCopy.clearAddress}
                    onClick={() => setRecipient("")}
                  >
                    <Icon name="x" size={12} />
                  </button>
                ) : (
                  <button
                    type="button"
                    className="zkm-btn-reset ww-withdraw__paste"
                    onClick={paste}
                  >
                    {claimCopy.paste} <Icon name="copy" size={12} />
                  </button>
                )}
              </label>
            </div>
            {saved.length > 0 && (
              <div className="ww-withdraw__saved">
                <span className="ww-withdraw__saved-title">{claimCopy.savedWallets}</span>
                {saved.map((w) => (
                  <button
                    key={w.address}
                    type="button"
                    className="zkm-btn-reset zkm-pressable ww-withdraw__saved-row"
                    onClick={() => pick(w)}
                  >
                    <Icon name="wallet" size={18} color="var(--text-secondary)" />
                    <b>{w.name}</b>
                    <span>{shortL1Addr(w.address)}</span>
                  </button>
                ))}
              </div>
            )}
            {facts}
            {limitNotice}
            {belowSwapFloor && <span className="ww-pay__error">{claimCopy.belowSwapFloor}</span>}
            {!isDesktopL1SubmitActive() && (
              <>
                <div className="ww-deposit__or">
                  <hr className="ww-divider" />
                  <span>{claimCopy.or}</span>
                  <hr className="ww-divider" />
                </div>
                <button
                  type="button"
                  className="zkm-btn-reset zkm-pressable ww-deposit__connect ww-connect-wallet"
                  onClick={() => {
                    if (!l1.account) return void l1.connect()
                    setRecipient(l1.account)
                    setWalletName((n) => n || l1.walletName || "")
                  }}
                >
                  <span className="ww-deposit__connect-icon">
                    <Icon name="plugs-connected" size={20} color="var(--ink)" />
                  </span>
                  <span className="ww-deposit__connect-text">
                    <b>{l1.account ? claimCopy.useConnectedWallet : claimCopy.connectWallet}</b>
                    <span>
                      {l1.account
                        ? `${l1.walletName ?? claimCopy.wallet} · ${shortL1Addr(l1.account)}`
                        : claimCopy.walletOptions}
                    </span>
                  </span>
                  <Icon name="chevron-right" size={16} color="var(--text-secondary)" />
                </button>
              </>
            )}
            {valid && !cleared && (
              <ScreeningNotice
                flow="withdraw"
                verdict={verdict}
                checkingCopy={claimCopy.checkingAddress}
                blockedFallback={claimCopy.addressBlocked}
                errorCopy={claimCopy.addressUnverified}
                onRetry={rescreen}
              />
            )}
          </div>
          <PrimaryGradientButton
            title={claimCopy.claim}
            isDisabled={!valid || !cleared || overLimit}
            onClick={() => setPhase("confirm")}
            style={{ width: "100%", height: 48 }}
          />
          {onClaimInstead && (
            <button
              type="button"
              className="zkm-btn-reset ww-claim-l1__alt"
              onClick={onClaimInstead}
            >
              {claimCopy.claimPrivately}
            </button>
          )}
        </>
      )}

      {phase === "confirm" && (
        <>
          <div className="ww-fund__fields">
            {facts}
            {limitNotice}
            {belowSwapFloor ? (
              <span className="ww-pay__error">{claimCopy.belowSwapFloor}</span>
            ) : (
              <p className="ww-claim-l1__caption">{claimCopy.checkAddress}</p>
            )}
            {linkRecovers && (!!bridge || !receiveOption.direct) && (
              <p className="ww-claim-l1__caption" data-testid="claim-link-recovery">
                {claimCopy.linkRecovery}
              </p>
            )}
          </div>
          {link.status !== "unclaimed" && <p role="alert">{closedLinkMessage(link.status)}</p>}
          {belowDirectFloor && <p role="alert">{claimCopy.belowDirectFloor}</p>}
          {bridge && <AcrossTerms terms={acrossTerms} />}
          <LocalPasskeyHint />
          <PrimaryGradientButton
            title={confirmTitle}
            isDisabled={
              busy ||
              !ready ||
              belowSwapFloor ||
              !confirmable ||
              !cleared ||
              link.status !== "unclaimed" ||
              !amountAtomic ||
              overLimit ||
              directFeeUnknown ||
              belowDirectFloor ||
              (!!bridge && !acrossTerms.accepted)
            }
            onClick={run}
            style={{ width: "100%", height: 48 }}
          />
          <button type="button" className="zkm-btn-reset ww-claim-l1__alt" onClick={backToForm}>
            {claimCopy.cancel}
          </button>
        </>
      )}

      {phase === "working" && <OperationHandOff onLeave={leave} />}
    </Modal>
  )
}
