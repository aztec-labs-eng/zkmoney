/**
 * The external-wallet leg of an accountless request payment, in the deposit flow: the network and
 * coin, then the payee's address or a connected wallet, on Ethereum or bridged in from another chain. The payer never touches a zk.money account, so this leg is public on
 * Ethereum and the chain is the only feedback channel.
 *
 * The address and its EIP-681 URI arrive pre-resolved from the landing. Only the manifest token is
 * offered: the quoted fee and the URI's amount are both in its units, so any other token would need
 * its own fee read and URI.
 */
import { useEffect, useRef, useState, type ReactNode } from "react"
import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import { formatUnits, type Address } from "viem"
import {
  addressShareDecision,
  bestEffort,
  depositTokenValuation,
  fixedAmountLimits,
  maximumCreditAtomic,
  maximumSendAtomic,
  maximumSendForCapacity,
  useStore,
  type AddressRoute,
  type RequestInlinePacket,
  type RequiredCredit,
} from "@obsidion/front-core"
import { Icon, PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { isDesktopL1SubmitActive } from "../../platform/desktopBridge"
import { Modal } from "../../ui/Modal"
import { usdBalance, shortL1Addr, tokenFigure } from "../../ui/format"
import { useCopy } from "../../ui/hooks"
import { DepositFromWalletModal } from "../deposit/DepositFromWalletModal"
import type { CarriedAmount } from "../deposit/DepositFromWalletModal"
import { ChangeWalletPicker } from "../deposit/ChangeWalletPicker/ChangeWalletPicker"
import { DepositQrSheet } from "../deposit/DepositQrSheet"
import { useL1Wallet } from "../../session/l1Wallet"
import { useSession } from "../../session/session"
import { BridgeInModal } from "../deposit/BridgeInModal"
import {
  bridgeInProvider,
  bridgeLanding,
  bridgeRoutes,
  profileBridge,
} from "../deposit/bridgeChains"
import {
  DepositFlow,
  type DepositFlowNav,
  type DepositFlowSheet,
  type DepositOrigin,
} from "../deposit/DepositFlow/DepositFlow"
import { groupedCents } from "../../ui/groupedCents"
import {
  settlementToken,
  useDepositTokens,
  type DepositTokenOption,
} from "../sipa/loadDepositFacts"
import testIcon from "../../assets/deposit/ethereum.webp"
import {
  OneTimeAddressPoints,
  oneTimeAddressPoints,
  OneTimeAddressWarning,
} from "../deposit/OneTimeAddressWarning"
import { AddressLimits, AddressLimitsDetail, tokenAmountLabel } from "../deposit/AddressLimits"
import { AddressCapacityPanel, capacityShareWarning } from "../deposit/AddressCapacity"
import { ADDRESS_RECHECK_NOTE } from "../limits/limitsCopy"
import { WalletAboutLimitsSheet } from "../limits/AboutLimitsSheet"
import { sourceFromTarget } from "../limits/capacitySources"
import type { LimitsTopic } from "../limits/aboutLimitsView"
import {
  capacityHold,
  targetEligibility,
  useTargetCapacity,
  type CapacityTarget,
} from "../deposit/targetCapacity"
import { fundingCapacityView } from "../deposit/fundingCapacity"
import { formatPublicLimit } from "../limits/publicLimit"
import type { AccountlessResolveResult } from "./accountlessRequest"
import { requestAmountDisplay } from "./requestLink"
import { clearPayment, holdPayment, paymentHeld } from "./unresolvedPayment"
import { useRowTxAmountCap } from "../token/useTxAmountCap"
import { useMockL1 } from "../../dev/mockDeposit"
import { endPayMock, mockPay, mockPayBridgeIn } from "../../dev/mockPay"

/** Why a fixed request cannot be paid. It never suggests more transfers to the same address. */
const OVER_LIMIT_COPY = {
  public: `Over the ${formatPublicLimit()} limit. Ask the requester for a new request with a smaller amount.`,
  protocol:
    "Over the network's maximum per deposit. Ask the requester for a new request with a smaller amount.",
  // The capacity line says why; this says what it holds.
  capacity: "Copy and scan are paused until this payment fits current capacity.",
  ceiling: "Ask the requester for a new request with a smaller amount.",
}

export function ExternalWalletPayModal({
  packet,
  result,
  onClose,
  onFeeChanged,
  onPaid,
}: {
  packet: RequestInlinePacket
  result: AccountlessResolveResult
  onClose: () => void
  /** The deposit fee moved under a send; the caller quotes again. */
  onFeeChanged: () => void
  /** The payment confirmed on Ethereum. */
  onPaid?: () => void
}) {
  const depositTokens = useDepositTokens()
  // The request names the token it is paid in: the cap and bucket of the row that token settles on apply.
  const rowToken = settlementToken(depositTokens, result.token) ?? result.token
  const txAmountCap = useRowTxAmountCap(rowToken)
  const config = getConfig()
  const { copied, copy } = useCopy()
  const [qr, setQr] = useState(false)
  const [aboutLimits, setAboutLimits] = useState<LimitsTopic>()
  // Copy or Show QR waiting on the capacity warning.
  const [warning, setWarning] = useState<"copy" | "qr">()
  // Dev `/pay/<tag>?mock=<view>` (src/dev/mockPay.tsx). Production drops it.
  const mock = import.meta.env.DEV ? mockPay() : undefined
  const realL1 = useL1Wallet({ expectedChainId: config.l1ChainId, rpcUrl: config.l1RpcUrl })
  const l1 = (import.meta.env.DEV ? useMockL1(mock, config.l1ChainId) : undefined) ?? realL1
  // Desktop launcher: no wallet extension, the transfer is approved in the default browser.
  const bridgeMode = isDesktopL1SubmitActive()
  const canFund = bridgeMode || !!l1.account
  const [fundOpen, setFundOpen] = useState(false)
  // The typed amount, kept while the wallet picker covers the sheet.
  const carried = useRef<CarriedAmount>(undefined)
  const [addressOpen, setAddressOpen] = useState(false)
  // A pay click made while disconnected, waiting on the wallet the picker is asking for.
  const [payOnConnect, setPayOnConnect] = useState(false)
  const [sent, setSent] = useState(false)
  const payee = result.sipaAddress as Address
  const bridge = profileBridge()
  const bridgeIn = import.meta.env.DEV && mock ? mockPayBridgeIn() : bridgeInProvider()
  // Paying from another chain bridges to the payee's address; it needs a connected wallet too.
  const [bridging, setBridging] = useState(!!mock?.seed?.bridge)
  const [bridgeOnConnect, setBridgeOnConnect] = useState(false)
  // A payment from this browser that nothing here can show settled: paying again could pay twice.
  const { database, device } = useSession()
  const held = useStore(device, (state) => paymentHeld(state, config.network, payee))
  const [unresolvedHere, setUnresolved] = useState(!!mock?.seed?.unresolved)
  const unresolved = held || unresolvedHere
  // A mock's sheets start at its view once; reopened, they start the real way.
  const endMock = <A extends unknown[]>(then: (...args: A) => void) =>
    import.meta.env.DEV && mock
      ? (...args: A) => {
          endPayMock()
          then(...args)
        }
      : then
  const [infoOpen, setInfoOpen] = useState(false)
  const close = endMock(onClose)

  const listed = depositTokens?.offered.find(
    (t) => !t.swapped && t.address.toLowerCase() === result.token.toLowerCase(),
  )
  const token: DepositTokenOption = listed ?? {
    address: result.token,
    symbol: packet.tokenSymbol ?? WALLET_TOKEN_SYMBOL,
    decimals: result.decimals,
    icon: testIcon,
    settlesIn: result.token,
    swapped: false,
  }
  // The token's own decimals; the resolve refuses a link that declares others.
  const decimals = result.decimals
  const amountDisplay = requestAmountDisplay(packet)
  const fee = formatUnits(result.feeAtomic, decimals)
  // A fixed-amount request is paid gross, and the sheet shows that total as the amount.
  const total = packet.amountAtomic > 0n ? formatUnits(result.grossAtomic, decimals) : undefined
  // The link pins the payee's address, so the "changes every time" point is a deposit-screen fact.
  const points = oneTimeAddressPoints(token.symbol).filter((p) => p.id !== "rotates")
  const route: AddressRoute =
    packet.amountAtomic > 0n
      ? {
          kind: "fixed-request",
          decimals,
          requestedAtomic: packet.amountAtomic,
          feeAtomic: result.feeAtomic,
          txAmountCap,
        }
      : { kind: "open-request", decimals, feeAtomic: result.feeAtomic, txAmountCap }
  const valuation = depositTokenValuation({
    accepted: depositTokens?.offered.map((t) => t.address) ?? [],
    token: result.token,
  })
  const fixed = packet.amountAtomic > 0n
  const maxSend = maximumSendAtomic(route, valuation)
  const expired = result.deployment === "expired"
  const target: CapacityTarget =
    result.deployment === "active" ? { kind: "active", token: rowToken } : { kind: "unproven" }
  const capacity = useTargetCapacity(target)
  const required: RequiredCredit =
    fixed && capacity.store
      ? {
          status: "known",
          atomic: packet.amountAtomic,
          token: capacity.store.key.token,
          decimals,
        }
      : { status: "unknown" }
  const eligibility = targetEligibility(capacity, required)
  const capacityView = fundingCapacityView({
    eligibility,
    mode: fixed ? "fixed" : "address",
    symbol: token.symbol,
    sentSymbol: token.symbol,
    exactCredit: true,
  })
  const share = addressShareDecision(eligibility, fixed)
  const capacityWarning = capacityShareWarning(share)
  const fitsNow =
    !fixed && eligibility.kind === "amount-unknown" && !eligibility.zero
      ? maximumSendForCapacity(route, eligibility.snapshot.availableAtomic, valuation)
      : undefined
  const fitsLabel =
    fitsNow !== undefined && maxSend !== undefined && fitsNow < maxSend
      ? tokenAmountLabel(fitsNow, decimals, token.symbol)
      : undefined
  const capacityDetail = fitsLabel && `To fit current capacity, send at most ${fitsLabel}.`
  // The address stays on screen, but nothing offers to pay an amount the limits or known capacity
  // refuse. The amount is never changed to fit.
  const over = fixedAmountLimits(route, valuation)?.over ?? capacityHold(eligibility)
  const limits = (
    <>
      <AddressLimits onInfo={() => setAboutLimits("limit")} />
      <AddressCapacityPanel
        view={capacityView}
        onRetry={capacity.retry}
        detail={capacityDetail}
        onAboutLimits={() => setAboutLimits("capacity")}
      />
    </>
  )
  const limitsDetails = {
    limit: (
      <AddressLimitsDetail
        symbol={token.symbol}
        decimals={decimals}
        maxSendAtomic={maxSend}
        maxCreditAtomic={maximumCreditAtomic(route, valuation)}
      />
    ),
    capacity: <p className="ww-about-limits__note">{ADDRESS_RECHECK_NOTE}</p>,
  }
  // Every share is checked when it happens: a reading can change while a sheet or warning is open.
  const copyAddress = () => {
    if (over) return
    if (capacityWarning) setWarning("copy")
    else void copy(result.sipaAddress)
  }
  const showQr = () => {
    if (over) return
    if (capacityWarning) setWarning("qr")
    else setQr(true)
  }
  const payFromAnotherChain = () => {
    if (over) return
    if (l1.account) return setBridging(true)
    setBridgeOnConnect(true)
    void l1.connect()
  }
  useEffect(() => {
    if (!bridgeOnConnect) return
    if (l1.account) {
      setBridgeOnConnect(false)
      if (!over) setBridging(true)
    } else if (!l1.pickerOpen) setBridgeOnConnect(false)
  }, [bridgeOnConnect, l1.account, l1.pickerOpen, over])
  const payWithWallet = () => {
    if (over) return
    if (canFund) return setFundOpen(true)
    setPayOnConnect(true)
    void l1.connect()
  }
  // As on the deposit screen: the click that opened the picker pays once a wallet connects.
  useEffect(() => {
    if (!payOnConnect) return
    if (canFund) {
      setPayOnConnect(false)
      if (!over) setFundOpen(true)
    } else if (!l1.pickerOpen) {
      setPayOnConnect(false)
    }
  }, [payOnConnect, canFund, l1.pickerOpen, over])
  // A payment that becomes known not to fit is no longer offered: its QR and warning close.
  useEffect(() => {
    if (!over) return
    setQr(false)
    setWarning(undefined)
  }, [over])

  const l1ChainId = config.l1ChainId
  const onL1 = (next: DepositOrigin) => next.chainId === l1ChainId
  // Another chain bridges in and lands as the request's token.
  const routes =
    bridge && bridgeIn && !bridgeMode ? bridgeRoutes(bridge, bridgeLanding([token])) : []

  const summary = (
    <div className="ww-paylink-summary">
      <span className="ww-paylink-summary__label">Pay @{packet.requesterTag}</span>
      <span className="ww-paylink-summary__amount">
        {total ? usdBalance(total) : amountDisplay ? usdBalance(amountDisplay) : "Any amount"}
      </span>
      {total && (
        <span className="ww-paylink-summary__note" data-testid="request-fee">
          Includes a {tokenFigure(fee, token.symbol)} deposit fee
        </span>
      )}
      {packet.note && <span className="ww-paylink-summary__note">{packet.note}</span>}
    </div>
  )

  // Why nothing more can be paid here; it replaces the first step's fields.
  const status: ReactNode = expired ? (
    <p className="ww-limit-reason" role="alert" data-testid="request-expired">
      This link has expired. Ask @{packet.requesterTag} for a new one.
    </p>
  ) : sent ? (
    <p className="ww-deposit__note" role="status" data-testid="request-sent">
      Payment sent. @{packet.requesterTag} receives it once Ethereum confirms it.
    </p>
  ) : unresolved ? (
    <div className="ww-deposit__stealth" data-testid="request-unresolved">
      <p className="ww-limit-reason" role="status">
        A payment to this address may already be on its way. Check your wallet&apos;s activity
        before you pay again.
      </p>
      <PrimaryGradientButton
        title="Pay again"
        buttonStyle="dark"
        onClick={() => {
          void bestEffort("unknown", clearPayment(database, config.network, payee))
          setUnresolved(false)
        }}
      />
    </div>
  ) : undefined

  const addressSheet = (nav: DepositFlowNav) => (
    <Modal
      variant="bare"
      label="Pay with an Ethereum wallet"
      className="ww-deposit-warning ww-deposit-sheet ww-reqpay"
      onClose={close}
    >
      <div className="ww-deposit-warning__back">
        <TopNavIconButton
          icon="chevron-left"
          ariaLabel="Back"
          onClick={() => setAddressOpen(false)}
        />
      </div>
      <div className="ww-deposit-warning__close">
        <TopNavIconButton icon="x" ariaLabel="Close" onClick={close} />
      </div>
      {nav.crumb(false)}
      {summary}
      <div className="ww-deposit__stealth">
        <div className="ww-deposit__fields">
          {!total && (
            <div className="ww-deposit__facts">
              <div className="ww-deposit__fact">
                <span>Fee</span>
                <b>{tokenFigure(fee, token.symbol)}</b>
              </div>
            </div>
          )}
          <div className="ww-deposit__input">
            <span>Pay to</span>
            <button
              type="button"
              className="zkm-btn-reset ww-deposit__addr"
              disabled={!!over}
              onClick={copyAddress}
              title={result.sipaAddress}
            >
              {shortL1Addr(result.sipaAddress)}
              <Icon name={copied ? "check" : "copy"} size={16} />
            </button>
          </div>
          {limits}
        </div>

        <div className="ww-deposit__actions">
          <button
            type="button"
            className={`zkm-btn-reset ww-deposit__btn${over ? "" : " zkm-pressable"}`}
            disabled={!!over}
            onClick={showQr}
          >
            Show <Icon name="qr-code" size={24} />
          </button>
          <button
            type="button"
            className={`zkm-btn-reset ww-deposit__btn${over ? "" : " zkm-pressable"}`}
            disabled={!!over}
            onClick={copyAddress}
          >
            {copied ? "Copied" : "Copy"}
          </button>
        </div>

        {over ? (
          <p className="ww-limit-reason" role="alert" data-testid="request-over-limit">
            {OVER_LIMIT_COPY[over]}
          </p>
        ) : !total ? (
          <p className="ww-deposit__note">
            Send more than {tokenFigure(fee, token.symbol)}. That much is kept as the deposit fee.
            Anything at or below it is lost.
          </p>
        ) : (
          result.feeAtomic >= packet.amountAtomic && (
            <p className="ww-deposit__note">The fee exceeds what was requested.</p>
          )
        )}
      </div>

      <section className="ww-deposit__info">
        <button
          type="button"
          className="zkm-btn-reset ww-deposit__info-head"
          aria-expanded={infoOpen}
          onClick={() => setInfoOpen((o) => !o)}
        >
          Important information
          <Icon name={infoOpen ? "chevron-up" : "chevron-down"} size={16} />
        </button>
        {infoOpen && <OneTimeAddressPoints points={points} />}
      </section>
    </Modal>
  )

  /** The sheet the flow shows over its own steps. A sheet left for another network closes, and the
   *  flow opens that network's wallet. */
  const paySheet = (nav: DepositFlowNav): DepositFlowSheet | undefined => {
    if (fundOpen)
      return {
        key: "fund",
        node: (
          <DepositFromWalletModal
            l1={l1}
            deposit={{ address: payee, name: packet.requesterTag }}
            token={token}
            fee={fee}
            valuation={valuation}
            payee={packet.requesterTag}
            fixedAmount={fixed ? formatUnits(packet.amountAtomic, decimals) : undefined}
            initial={carried.current}
            onAmount={(next) => {
              carried.current = next
            }}
            crumb={nav.crumb}
            onChangeOrigin={nav.change}
            onChangeWallet={nav.changeWallet}
            onBack={() => setFundOpen(false)}
            onClose={close}
            // The hold saved before the send stays until the payer chooses to pay again.
            onSent={() => {
              setFundOpen(false)
              setSent(true)
            }}
            onSendFailed={() => {
              // A failed receipt read does not prove nothing was sent.
              setSent(false)
              setUnresolved(true)
            }}
            onSendUnresolved={() => {
              setUnresolved(true)
              setFundOpen(false)
            }}
            onApproving={(submission) => holdPayment(database, config.network, payee, submission)}
            onNotApproved={(submission) =>
              void bestEffort("unknown", clearPayment(database, config.network, payee, submission))
            }
            onFeeChanged={onFeeChanged}
            onConfirmed={onPaid}
          />
        ),
        onOrigin: (next) => {
          if (onL1(next)) return "kept"
          setFundOpen(false)
          return "closed"
        },
      }
    if (bridging && bridge && bridgeIn)
      return {
        key: "bridge",
        node: (
          <BridgeInModal
            bridge={bridge}
            provider={bridgeIn}
            account={l1.account}
            l1={l1}
            walletName={l1.walletName ?? "Wallet"}
            toLabel={packet.requesterTag}
            fixedAmount={total}
            l1ChainId={l1ChainId}
            l1ChainName="Ethereum"
            coins={[token]}
            arriving={(coin, amount) => ({
              amount:
                groupedCents(
                  String(Math.max(0, Number(formatUnits(amount, coin.decimals)) - Number(fee))),
                ) ?? "0",
              symbol: coin.symbol,
            })}
            recipient={async () => payee}
            onSent={(originTxHash) => {
              // Kept until the payer chooses to pay again: the bridge may still be filling.
              void bestEffort(
                "unknown",
                holdPayment(database, config.network, payee, originTxHash),
              )
              setSent(true)
            }}
            origin={nav.origin}
            onEthereum={endMock(() => {
              setBridging(false)
              nav.restart()
            })}
            onRetry={endMock(() => {
              // A bridge that ended short leaves the payment held: the payer chooses to pay again.
              setBridging(false)
              setSent(false)
              setUnresolved(false)
              nav.restart()
            })}
            onChangeOrigin={nav.change}
            onChangeWallet={nav.changeWallet}
            crumb={nav.crumb}
            onBack={endMock(() => setBridging(false))}
            onClose={close}
          />
        ),
        onOrigin: (next) => {
          if (!onL1(next)) return "kept"
          setBridging(false)
          return "closed"
        },
      }
    if (addressOpen && !status)
      return {
        key: "address",
        node: addressSheet(nav),
        onOrigin: (next) => {
          if (onL1(next)) return "kept"
          setAddressOpen(false)
          return "closed"
        },
      }
    return undefined
  }

  return (
    <>
      <DepositFlow
        l1ChainId={l1ChainId}
        chainName="Ethereum"
        // The quoted fee and the URI's amount are in the request's token: Ethereum offers only it.
        coins={[token]}
        token={token}
        settlementSymbol={token.symbol}
        onPickToken={() => {}}
        routes={routes}
        startChainId={mock?.seed?.origin?.chainId}
        startSymbol={mock?.seed?.origin?.symbol}
        heading={summary}
        labels={{
          from: "Pay from",
          address: "Payment address",
          l1Detail: "Send on Ethereum · no bridge",
          walletBlocked: over ? OVER_LIMIT_COPY[over] : undefined,
        }}
        l1Note={`Send ${token.symbol} to @${packet.requesterTag}'s address from any exchange, or from a wallet you connect.`}
        fundReady={!over}
        bridgeReady={!over}
        addressReady
        status={status}
        onAddress={() => setAddressOpen(true)}
        onWallet={(kind) => (kind === "fund" ? payWithWallet() : payFromAnotherChain())}
        sheet={paySheet}
        walletPicker={(done) => <ChangeWalletPicker l1={l1} onPicked={done} />}
        onClose={close}
      />

      {qr && !expired && (
        <DepositQrSheet
          title="Payment address"
          address={result.sipaAddress}
          paymentUri={result.paymentUri}
          copied={copied}
          limits={limits}
          onCopy={copyAddress}
          onClose={() => setQr(false)}
        />
      )}

      {warning && (
        <OneTimeAddressWarning
          capacityWarning={capacityWarning}
          onClose={() => setWarning(undefined)}
          onGotIt={() => {
            setWarning(undefined)
            if (over) return
            if (warning === "qr") setQr(true)
            else void copy(result.sipaAddress)
          }}
        />
      )}
      {aboutLimits && (
        <WalletAboutLimitsSheet
          topic={aboutLimits}
          details={limitsDetails}
          capacity={sourceFromTarget(capacity)}
          settlementSymbol={token.symbol}
          // The request page sits outside the account context; a visitor may have no account.
          account={false}
          onClose={() => setAboutLimits(undefined)}
        />
      )}
    </>
  )
}
