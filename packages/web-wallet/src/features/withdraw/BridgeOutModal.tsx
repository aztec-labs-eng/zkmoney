import { useEffect, useState } from "react"
import { formatUnits, getAddress, isAddress, parseUnits, type Address } from "viem"
import { DEFAULT_DECIMALS, WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import {
  useContractServiceContext,
  useResource,
  useStore,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import type { BridgeOutQuote, BridgeOutToken } from "@obsidion/sdk"
import {
  GradientText,
  Icon,
  PrimaryGradientButton,
  Spinner,
  TopNavIconButton,
} from "@obsidion/web-ds"
import { showReportableError } from "../../errors/errorModal"
import { useSession } from "../../platform/session"
import { isPasskeyCancelled } from "@obsidion/passkey-web"
import { ChainIcon } from "../../ui/ChainIcon"
import {
  amountError,
  floorToCents,
  parseAmount,
  shortL1Addr,
  tokenFigure,
  usdFigure,
} from "../../ui/format"
import { Modal } from "../../ui/Modal"
import { MoveReview } from "../../ui/MoveReview"
import { PickerList } from "../../ui/PickerList"
import { TransferWidget } from "../../ui/TransferWidget"
import { useScreenedAddress } from "../../ui/screening"
import { CoinIcon } from "../deposit/DepositAddressSheet"
import { WaitingBlock } from "../deposit/WaitingBlock"
import { quoteBridgeOut, submitBridgeOut, type BridgeOutChain } from "./bridgeOut"
import { SpeedRow, useSpeedChoice, useSpeedOutcome } from "./speedChoice"
import { useWithdrawals } from "./useWithdrawals"
import { tokenName, withdrawalReceiveAsset } from "./withdrawAssets"

export type BridgeOutStep = "amount" | "chain" | "token" | "review" | "status"

const RELEASING = new Set([
  "submitting",
  "l2_mined",
  "awaiting_proven",
  "finalizing_l1",
  "swapping",
])

/**
 * Withdraw to another chain: the private balance's DAI leaves through an Across escrow and lands as
 * USDC or USDT on the chain picked, at the address typed. Ethereum hands back to the plain
 * withdrawal.
 */
export function BridgeOutModal({
  routes,
  l1ChainId,
  initialRecipient,
  initialAmount,
  initialStep = "amount",
  onEthereum,
  onFresh,
  onClose,
}: {
  routes: BridgeOutChain[]
  l1ChainId: number
  initialRecipient?: Address
  initialAmount?: string
  initialStep?: BridgeOutStep
  onEthereum: (recipient?: Address) => void
  onFresh?: () => void
  /** `sent` once a bridge-out is away. */
  onClose: (sent: boolean) => void
}) {
  const session = useSession()
  const obsidionWallet = useResource(session.wallet)
  const obsidionAccount = useResource(session.account)
  const tokenService = useResource(session.token)
  const balances = session.balances
  const { contractService } = useContractServiceContext()
  const wallet = useStore(balances.view)
  const [address, setAddress] = useState<string>(initialRecipient ?? "")
  const recipient = isAddress(address) ? getAddress(address) : undefined
  const { screener } = useScreenedAddress(recipient ?? null, "withdraw")
  const { records } = useWithdrawals()

  const [step, setStep] = useState<BridgeOutStep>(initialStep)
  const [chainId, setChainId] = useState(routes[0]?.chain.chainId)
  const route = routes.find((r) => r.chain.chainId === chainId) ?? routes[0]
  const [symbol, setSymbol] = useState<BridgeOutToken | undefined>(route?.tokens[0]?.symbol)
  const [amount, setAmount] = useState(initialAmount ?? "")
  const [quote, setQuote] = useState<
    BridgeOutQuote & { withdrawalFee: bigint; proverTip: bigint; key: string }
  >()
  const [quoting, setQuoting] = useState(false)
  const [quoteFailed, setQuoteFailed] = useState(false)
  const [sending, setSending] = useState(false)
  const [localId, setLocalId] = useState<string>()

  const balance = wallet.main?.atomic ?? 0n
  const typed = parseAmount(amount)
  const burn =
    Number.isFinite(typed) && typed > 0 ? parseUnits(amount, DEFAULT_DECIMALS) : undefined
  const chainName = route?.chain.name ?? ""
  const minutes = route?.chain.etaMinutes
  const output = symbol && withdrawalReceiveAsset(symbol)

  // The tip comes out of the burn, so it only lowers what lands.
  const speed = useSpeedChoice({
    active: step === "review",
    node: obsidionWallet?.node,
    amount: burn,
  })
  const speedOutcome = useSpeedOutcome(
    speed,
    speed.offer && quote && burn !== undefined
      ? burn > quote.withdrawalFee + WITHDRAW_RELAYER_TIP + speed.offer.proverTip
      : undefined,
  )
  const { proverTip } = speedOutcome
  const tip = speed.pricedTip

  const key = route && symbol && burn ? `${route.chain.chainId}:${symbol}:${burn}` : undefined
  useEffect(() => {
    // A new tip re-prices the same bridge, so its last quote stays up meanwhile.
    setQuote((last) => (last && last.key === key ? last : undefined))
    setQuoteFailed(false)
    if (!route || !symbol || !burn || !key) return
    let stale = false
    setQuoting(true)
    const timer = setTimeout(() => {
      quoteBridgeOut({ chainId: route.chain.chainId, token: symbol, amount: burn, proverTip: tip })
        .then((next) => !stale && setQuote({ ...next, key }))
        .catch((e: unknown) => {
          console.warn("[bridge-out] quote failed", e)
          if (!stale) setQuoteFailed(true)
        })
        .finally(() => !stale && setQuoting(false))
    }, 400)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [route, symbol, burn, key, tip])

  const received = quote && output ? formatUnits(quote.minReceived, 6) : undefined
  const fee =
    quote && burn && received
      ? Math.max(0, Number(formatUnits(burn, DEFAULT_DECIMALS)) - Number(received))
      : undefined

  const send = async () => {
    if (!quote || !route || !symbol || !recipient) return
    setSending(true)
    try {
      const record = await submitBridgeOut(
        {
          wallet: obsidionWallet!,
          account: obsidionAccount!,
          tokenService: tokenService!,
          contractService: contractService!,
          screener,
        },
        {
          recipient,
          amountDisplay: amount,
          chain: route.chain,
          token: symbol,
          quote,
          proverTip,
        },
        () => {},
      )
      setLocalId(record.localId)
      setStep("status")
    } catch (e) {
      if (!isPasskeyCancelled(e)) showReportableError(e, "withdraw:bridge-out")
    } finally {
      setSending(false)
    }
  }

  const close = () => onClose(localId !== undefined)
  const record: WithdrawalRecord | undefined = records.find((r) => r.localId === localId)
  const to = recipient ? shortL1Addr(recipient) : "Your address"
  const paste = () =>
    navigator.clipboard
      .readText()
      .then((text) => setAddress(text.trim()))
      .catch(() => {})
  const back =
    step === "chain" || step === "token" || step === "review" ? () => setStep("amount") : undefined

  return (
    <Modal
      variant="bare"
      label="Bridge out"
      className="ww-deposit-warning ww-deposit-sheet ww-bridge-sheet"
      onClose={close}
    >
      {back && (
        <div className="ww-deposit-warning__back">
          <TopNavIconButton icon="chevron-left" ariaLabel="Back" onClick={back} />
        </div>
      )}
      <div className="ww-deposit-warning__close">
        <TopNavIconButton icon="x" ariaLabel="Close" onClick={close} />
      </div>

      {step === "amount" && route && output && (
        <>
          <div className="ww-deposit-sheet__head">
            <GradientText size={24} weight={700}>
              Bridge out
            </GradientText>
          </div>
          <div className="ww-fund__fields">
            <label className="ww-withdraw__field">
              <span>Destination address</span>
              <span className="ww-withdraw__box">
                <input
                  placeholder="Paste an address"
                  spellCheck={false}
                  data-testid="bridge-out-address"
                  value={address}
                  onChange={(e) => setAddress(e.target.value.trim())}
                />
                {address ? (
                  <button
                    type="button"
                    className="zkm-btn-reset ww-withdraw__clear"
                    aria-label="Clear address"
                    onClick={() => setAddress("")}
                  >
                    <Icon name="x" size={12} />
                  </button>
                ) : (
                  <button
                    type="button"
                    className="zkm-btn-reset ww-withdraw__paste"
                    onClick={paste}
                  >
                    Paste <Icon name="copy" size={12} />
                  </button>
                )}
              </span>
            </label>
            {address && !recipient && (
              <span className="ww-pay__error">Enter a valid 0x address</span>
            )}
          </div>
          <TransferWidget
            from={{
              label: "From",
              who: "Private balance",
              testId: "bridge-out-from",
              amount: (
                <input
                  inputMode="decimal"
                  placeholder="0"
                  aria-label="Amount"
                  data-testid="bridge-out-amount"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value.trim())}
                />
              ),
              note: (
                <>
                  Balance: {tokenFigure(formatUnits(balance, DEFAULT_DECIMALS), "DAI")}
                  <button
                    type="button"
                    className="zkm-btn-reset ww-pay__max"
                    onClick={() => setAmount(floorToCents(balance, DEFAULT_DECIMALS))}
                  >
                    MAX
                  </button>
                </>
              ),
              asset: {
                icon: <CoinIcon token={withdrawalReceiveAsset("DAI")} size={32} />,
                symbol: "DAI",
                chain: "Ethereum",
              },
            }}
            to={{
              label: "To",
              who: to,
              testId: "bridge-out-to",
              amount: `≈ ${received ? Number(received).toFixed(2) : "0"}`,
              note:
                fee !== undefined
                  ? `Fee ${usdFigure(String(fee))}`
                  : quoting
                  ? "Getting a quote…"
                  : quoteFailed
                  ? "Couldn't get a quote. Check the amount and try again."
                  : undefined,
              asset: {
                icon: <CoinIcon token={output} size={32} badge={false} />,
                symbol: output.symbol,
                chain: chainName,
                onPick: () => setStep("chain"),
              },
            }}
          />
          {amountError(amount) && <span className="ww-pay__error">{amountError(amount)}</span>}
          {burn !== undefined && burn > balance && (
            <span className="ww-pay__error">Balance not enough</span>
          )}
          <PrimaryGradientButton
            title="Review"
            testId="bridge-out-review"
            isDisabled={!quote || !recipient || burn === undefined || burn > balance}
            onClick={() => setStep("review")}
            className="ww-deposit-sheet__cta"
          />
        </>
      )}

      {step === "chain" && (
        <>
          <GradientText size={20} weight={700}>
            Select destination chain
          </GradientText>
          <PickerList
            searchLabel="Search chains"
            section="Popular chains"
            selected={String(route?.chain.chainId)}
            items={[
              {
                id: String(l1ChainId),
                icon: <ChainIcon chainId={l1ChainId} name="Ethereum" />,
                title: "Ethereum",
                detail: "Direct withdrawal · no bridge fee",
              },
              ...routes.map(({ chain }) => ({
                id: String(chain.chainId),
                icon: <ChainIcon chainId={chain.chainId} name={chain.name} />,
                title: chain.name,
                detail: `~${chain.etaMinutes} min`,
              })),
            ]}
            onPick={(id) => {
              if (Number(id) === l1ChainId) return onEthereum(recipient)
              const next = routes.find((r) => r.chain.chainId === Number(id))
              setChainId(Number(id))
              if (!next?.tokens.some((t) => t.symbol === symbol)) setSymbol(next?.tokens[0]?.symbol)
              setStep("token")
            }}
          />
        </>
      )}

      {step === "token" && route && (
        <>
          <GradientText size={20} weight={700}>
            Select destination token
          </GradientText>
          <PickerList
            searchLabel="Search tokens"
            section="Tokens you can receive"
            selected={symbol}
            items={route.tokens.map((token) => ({
              id: token.symbol,
              icon: (
                <CoinIcon token={withdrawalReceiveAsset(token.symbol)} size={32} badge={false} />
              ),
              title: tokenName(token.symbol),
              tag: token.symbol,
              detail: `${route.chain.name} · ${shortL1Addr(token.address)}`,
            }))}
            onPick={(next) => {
              setSymbol(next as BridgeOutToken)
              setStep("amount")
            }}
          />
        </>
      )}

      {step === "review" && quote && output && burn !== undefined && received && recipient && (
        <>
          <div className="ww-deposit-sheet__head">
            <span className="ww-deposit-coin__icon" aria-hidden>
              <Icon name="arrow-up" size={28} color="#fff" />
            </span>
            <GradientText size={24} weight={700}>
              Bridge out
            </GradientText>
          </div>
          <MoveReview
            to={to}
            toDetail={recipient}
            token={`${output.symbol} · ${chainName}`}
            send={`${tokenFigure(amount, "DAI")} ≈ ${tokenFigure(received, output.symbol)}`}
            feeLabel="Bridge fee"
            speed={<SpeedRow choice={speed} outcome={speedOutcome} />}
            fee={usdFigure(String(fee ?? 0))}
            total={usdFigure(amount)}
            network={
              <>
                Ethereum → {chainName}
                {minutes && <small> · arrives in ~{minutes} min</small>}
              </>
            }
          />
          <PrimaryGradientButton
            title={sending ? "Withdrawing…" : "Bridge out"}
            testId="bridge-out-send"
            isDisabled={sending || quoting || quote.proverTip !== proverTip}
            onClick={() => void send()}
            className="ww-deposit-sheet__cta"
          />
        </>
      )}

      {step === "status" && (
        <BridgeOutStatus
          record={record}
          chainName={chainName}
          recipient={to}
          onAgain={() => setStep("amount")}
          onFresh={onFresh}
        />
      )}
    </Modal>
  )
}

function BridgeOutStatus({
  record,
  chainName,
  recipient,
  onAgain,
  onFresh,
}: {
  record?: WithdrawalRecord
  chainName: string
  recipient: string
  onAgain: () => void
  onFresh?: () => void
}) {
  const phase = record?.phase ?? "submitting"
  const output = record?.swapOutput ?? "USDC"
  const received = record?.bridgeOut
    ? tokenFigure(formatUnits(BigInt(record.bridgeOut.minReceived), 6), output)
    : undefined
  if (phase === "done")
    return (
      <>
        <div className="ww-deposit-sheet__head">
          <Icon name="check" size={44} color="var(--accent-green)" strokeWidth={2.5} />
          <GradientText size={24} weight={700}>
            {received} sent
          </GradientText>
          <p>
            Your funds left zk.money privately and reached {recipient} on {chainName}.
          </p>
        </div>
        <div className="ww-deposit-sheet__status ww-deposit-sheet__status--spotted">
          <span className="ww-deposit-sheet__dot" />
          <span className="ww-deposit-sheet__status-text">
            <b>Arrived on {chainName}</b>
            <span>
              {tokenFigure(record?.amount ?? "0", "DAI")} withdrawn · {received} received
            </span>
          </span>
        </div>
        <p className="ww-deposit-sheet__note">You can close this screen.</p>
      </>
    )
  if (phase === "recoverable" || phase === "failed")
    return (
      <>
        <div className="ww-deposit-sheet__head">
          <Icon name="x" size={44} color="var(--accent-pink)" strokeWidth={2.5} />
          <GradientText size={24} weight={700}>
            {phase === "failed" ? "Withdrawal didn't complete" : "Bridge didn't complete"}
          </GradientText>
          <p>
            {phase === "failed"
              ? "The transaction was not included. Your funds are still in your private balance."
              : `The withdrawal went through, but the bridge to ${chainName} didn't fill. Your funds are waiting on Ethereum.`}
          </p>
        </div>
        <div className="ww-deposit-sheet__status ww-deposit-sheet__status--held">
          <span className="ww-deposit-sheet__dot" />
          <span className="ww-deposit-sheet__status-text">
            <b>What happened</b>
            <span>
              {phase === "failed"
                ? "The proof expired before it was included · no fee charged"
                : "The route expired before it filled · no bridge fee charged. Recover the funds from Activity."}
            </span>
          </span>
        </div>
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-deposit__btn ww-deposit-sheet__ghost"
          onClick={onAgain}
        >
          Try again
        </button>
        {onFresh && (
          <button type="button" className="zkm-btn-reset ww-deposit__link" onClick={onFresh}>
            Withdraw on Ethereum to a fresh address
          </button>
        )}
      </>
    )
  const bridging = phase === "bridging"
  return (
    <>
      <div className="ww-deposit-sheet__head">
        <Spinner size={44} />
        <GradientText size={24} weight={700}>
          Withdrawing to {chainName}
        </GradientText>
        <p>
          Leaving zk.money privately, then Ethereum → {chainName} → {recipient}.
        </p>
      </div>
      <WaitingBlock
        title={bridging ? "Bridging · step 2 of 2" : "Withdrawing · step 1 of 2"}
        line={
          bridging
            ? `Bridging to ${chainName}`
            : RELEASING.has(phase) && record?.l2TxHash
            ? "Proof sent"
            : "Sending the proof"
        }
        lastReadAt={record?.phaseEnteredAt}
        checking={false}
        onCheck={() => {}}
      />
      <p className="ww-deposit-sheet__note">You can close this; we&apos;ll notify you.</p>
    </>
  )
}
