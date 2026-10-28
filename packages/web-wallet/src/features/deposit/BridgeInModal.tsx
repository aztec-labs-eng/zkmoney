import { useEffect, useMemo, useState } from "react"
import {
  createPublicClient,
  erc20Abi,
  formatUnits,
  http,
  parseUnits,
  type Address,
  type Hex,
} from "viem"
import {
  BridgeInStorage,
  type BridgeInProvider,
  type BridgeInQuote,
  type BridgeInRecord,
} from "@obsidion/front-core"
import type { ConfigBridge, ConfigBridgeChain } from "@obsidion/config-client"
import {
  GradientText,
  Icon,
  PrimaryGradientButton,
  Spinner,
  TopNavIconButton,
} from "@obsidion/web-ds"
import { Modal } from "../../ui/Modal"
import { PickerList } from "../../ui/PickerList"
import { TransferWidget } from "../../ui/TransferWidget"
import { MoveReview } from "../../ui/MoveReview"
import { ChainIcon } from "../../ui/ChainIcon"
import {
  amountError,
  floorToCents,
  parseAmount,
  shortL1Addr,
  tokenFigure,
  usdFigure,
} from "../../ui/format"
import { showReportableError } from "../../errors/errorModal"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { CoinIcon } from "./DepositAddressSheet"
import { WaitingBlock } from "./WaitingBlock"
import { bridgeChainFor } from "./bridgeChains"
import { getL1Clients, isWalletRejection } from "./l1Wallet"
import type { DepositTokenOption } from "./loadDepositFacts"
import { tokenName } from "../withdraw/withdrawAssets"

const POLL_MS = 10_000

type Step = "amount" | "chain" | "token" | "review" | "status"

type OriginToken = ConfigBridgeChain["in"][number]

const tokenAddress = (token: OriginToken): Address | undefined =>
  "address" in token ? (token.address as Address) : undefined

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

let store: BridgeInStorage | undefined
const bridgeIns = () => (store ??= new BridgeInStorage(webStorage))

/** A saved wallet's account is not the one connected: switch in the wallet, or bridge from the connected one. */
export function SwitchAccountModal({
  walletName,
  saved,
  connected,
  onUseConnected,
  onClose,
}: {
  walletName: string
  saved: Address
  connected: Address
  onUseConnected: () => void
  onClose: () => void
}) {
  return (
    <Modal
      variant="bare"
      label={`Switch account in ${walletName}`}
      className="ww-deposit-warning ww-deposit-sheet"
      onClose={onClose}
    >
      <div className="ww-deposit-warning__close">
        <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />
      </div>
      <div className="ww-deposit-sheet__head">
        <Icon name="refresh" size={32} color="var(--accent-gold)" />
        <GradientText size={24} weight={700}>
          Switch account in {walletName}
        </GradientText>
        <p>
          {walletName} is connected with a different account. Switch to the saved one to deposit
          from it.
        </p>
      </div>
      <div className="ww-deposit-sheet__status ww-deposit-sheet__status--held">
        <Spinner size={14} />
        <span className="ww-deposit-sheet__status-text">
          <b>Accounts</b>
          <span>
            Saved {shortL1Addr(saved)} · Connected {shortL1Addr(connected)}
          </span>
        </span>
      </div>
      <p className="ww-deposit-sheet__note">
        Switch accounts in {walletName} and this screen updates. Or deposit from the connected
        account.
      </p>
      <button
        type="button"
        className="zkm-btn-reset zkm-pressable ww-deposit__btn ww-deposit-sheet__ghost"
        data-testid="bridge-in-use-connected"
        onClick={onUseConnected}
      >
        Use connected account
      </button>
    </Modal>
  )
}

/**
 * Bridge in from a wallet on another chain: the bridge swaps into DAI and pays a fresh deposit
 * address on L1 exactly the amount asked, the fee on top, and the deposit carries on from there. Picking Ethereum hands
 * back to the direct deposit.
 */
export function BridgeInModal({
  bridge,
  provider,
  account,
  walletName,
  savedWallet = false,
  handle,
  toLabel,
  fixedAmount,
  l1ChainId,
  l1ChainName,
  coins,
  arriving,
  recipient,
  onSent,
  onEthereum,
  onAddressInstead,
  onClose,
}: {
  bridge: ConfigBridge
  provider: BridgeInProvider
  account: Address
  walletName: string
  /** Opened from a saved wallet rather than a fresh connection. */
  savedWallet?: boolean
  handle?: string
  /** Who the bridge pays, where it is not this wallet: a request's payee. */
  toLabel?: string
  /** What must land, where the amount is not the payer's to choose: a fixed request's gross. */
  fixedAmount?: string
  l1ChainId: number
  l1ChainName: string
  /** The L1 deposit tokens; every bridge-in lands as the one the sweep deposits unswapped. */
  coins: DepositTokenOption[]
  /** What reaches the private balance for `amount` landing as `token`. */
  arriving: (
    token: DepositTokenOption,
    amount: bigint,
  ) => { amount: string; symbol: string } | undefined
  /** A fresh deposit address for this bridge-in. */
  recipient: () => Promise<Address | undefined>
  /** The address was paid by the bridge call in `originTxHash`. */
  onSent: (originTxHash: Hex) => void
  onEthereum: () => void
  onAddressInstead: () => void
  onClose: () => void
}) {
  const landing = coins.find((c) => !c.swapped && sameAddress(c.address, c.settlesIn))
  const routes = useMemo(
    () =>
      landing
        ? bridge.chains
            .map((chain) => ({
              chain,
              tokens: chain.in.filter((t) => t.comingSoon || tokenAddress(t) !== undefined),
            }))
            .filter((route) => route.tokens.some((t) => !t.comingSoon))
        : [],
    [bridge, landing],
  )
  const [step, setStep] = useState<Step>("amount")
  const [chainId, setChainId] = useState(routes[0]?.chain.chainId)
  const route = routes.find((r) => r.chain.chainId === chainId) ?? routes[0]
  const [symbol, setSymbol] = useState(route?.tokens.find((t) => !t.comingSoon)?.symbol)
  const origin = route?.tokens.find((t) => t.symbol === symbol && !t.comingSoon)
  const originCoin = coins.find((c) => c.symbol === symbol)
  const [amount, setAmount] = useState(fixedAmount ?? "")
  const [balance, setBalance] = useState<bigint>()
  const [originDecimals, setOriginDecimals] = useState<number>()
  const [quote, setQuote] = useState<BridgeInQuote>()
  const [quoting, setQuoting] = useState(false)
  const [quoteError, setQuoteError] = useState<string>()
  const [sending, setSending] = useState(false)
  const [record, setRecord] = useState<BridgeInRecord>()
  const [checking, setChecking] = useState(false)
  const [lastReadAt, setLastReadAt] = useState<number>()

  // The quote's input and fee are in the origin token's units; what lands is in the landing's.
  const inDecimals = originDecimals ?? originCoin?.decimals ?? 6
  const outDecimals = landing?.decimals ?? 18
  // A request fixes what lands; otherwise the amount is what leaves the wallet, fee included.
  const exactOutput = fixedAmount !== undefined
  const typed = parseAmount(amount)
  const typedAtomic =
    Number.isFinite(typed) && typed > 0
      ? parseUnits(amount, exactOutput ? outDecimals : inDecimals)
      : undefined
  const sized = (atomic: bigint) =>
    exactOutput ? { outputAmount: atomic } : { inputAmount: atomic }
  const lands = exactOutput ? typedAtomic : quote?.outputAmount
  const originChain = route && bridgeChainFor(route.chain)
  const originAddress = origin && tokenAddress(origin)
  const landed = landing && lands ? arriving(landing, lands) : undefined
  const settled = coins.find((c) => c.symbol === (landed?.symbol ?? landing?.symbol)) ?? coins[0]
  const landedText = (atomic: bigint) => {
    const next = landing && arriving(landing, atomic)
    return next ? `${next.amount} ${next.symbol}` : undefined
  }

  // The origin wallet's balance of the picked token, and its decimals there.
  useEffect(() => {
    if (!originChain || !originAddress) {
      setBalance(undefined)
      setOriginDecimals(undefined)
      return
    }
    let stale = false
    const reader = createPublicClient({ chain: originChain, transport: http() })
    const token = { address: originAddress, abi: erc20Abi } as const
    reader
      .readContract({ ...token, functionName: "balanceOf", args: [account] })
      .then((value) => !stale && setBalance(value))
      .catch(() => !stale && setBalance(undefined))
    reader
      .readContract({ ...token, functionName: "decimals" })
      .then((value) => !stale && setOriginDecimals(value))
      .catch(() => {})
    return () => {
      stale = true
    }
  }, [originChain, originAddress, account])

  // A quote for what was typed, priced to a placeholder recipient until the address is taken.
  useEffect(() => {
    setQuote(undefined)
    setQuoteError(undefined)
    if (!route || !originAddress || !landing || !typedAtomic) return
    let stale = false
    setQuoting(true)
    const timer = setTimeout(() => {
      provider
        .quote({
          originChainId: route.chain.chainId,
          inputToken: originAddress,
          destinationChainId: l1ChainId,
          outputToken: landing.address as Address,
          ...sized(typedAtomic),
          depositor: account,
          recipient: account,
        })
        .then((next) => !stale && setQuote(next))
        .catch((e: unknown) => {
          console.warn("[bridge-in] quote failed", e)
          if (!stale) setQuoteError(e instanceof Error ? e.message : String(e))
        })
        .finally(() => !stale && setQuoting(false))
    }, 400)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [route, originAddress, landing, typedAtomic, exactOutput, provider, l1ChainId, account])

  // While bridging, ask the provider until it fills, refunds or expires.
  const check = async (current: BridgeInRecord) => {
    setChecking(true)
    try {
      const next = await provider.status(current.originChainId, current.originTxHash)
      setLastReadAt(Date.now())
      if (next && next.status !== current.status) {
        const updated = await bridgeIns().put({
          ...current,
          ...next,
          ...(next.status === "pending" ? {} : { endTime: Date.now() }),
        })
        setRecord(updated)
      }
    } catch (e) {
      console.warn("[bridge-in] status read failed", e)
    } finally {
      setChecking(false)
    }
  }
  useEffect(() => {
    if (!record || record.status !== "pending") return
    void check(record)
    const timer = setInterval(() => void check(record), POLL_MS)
    return () => clearInterval(timer)
  }, [record?.originTxHash, record?.status])

  const send = async () => {
    if (!route || !originAddress || !landing || !typedAtomic || !originChain) return
    setSending(true)
    try {
      const to = await recipient()
      if (!to) return
      const fresh = await provider.quote({
        originChainId: route.chain.chainId,
        inputToken: originAddress,
        destinationChainId: l1ChainId,
        outputToken: landing.address as Address,
        ...sized(typedAtomic),
        depositor: account,
        recipient: to,
      })
      const { walletClient, chain } = await getL1Clients(route.chain.chainId, account)
      const reader = createPublicClient({ chain: originChain, transport: http() })
      let hash: Hex | undefined
      for (const tx of fresh.txs) {
        hash = await walletClient.sendTransaction({
          account,
          chain,
          to: tx.to,
          data: tx.data,
          value: tx.value,
        })
        await reader.waitForTransactionReceipt({ hash })
      }
      if (!hash) return
      onSent(hash)
      const saved = await bridgeIns().put({
        originTxHash: hash,
        originChainId: route.chain.chainId,
        depositor: account,
        recipient: to,
        symbol: origin?.symbol ?? landing.symbol,
        inputAmount: fresh.inputAmount.toString(),
        outputAmount: fresh.outputAmount.toString(),
        fee: fresh.fee.toString(),
        status: "pending",
        startTime: Date.now(),
      })
      setRecord(saved)
      setStep("status")
    } catch (e) {
      if (!isWalletRejection(e)) showReportableError(e, "deposit:bridge-in")
    } finally {
      setSending(false)
    }
  }

  const inFigure = (atomic: bigint) => tokenFigure(formatUnits(atomic, inDecimals), symbol ?? "")
  const outFigure = (atomic: bigint) =>
    tokenFigure(formatUnits(atomic, outDecimals), landing?.symbol ?? "")
  const chainName = route?.chain.name ?? ""
  const from = `${walletName} · ${shortL1Addr(account)}`
  const minutes = route?.chain.etaMinutes
  const back =
    step === "chain" || step === "token" || step === "review" ? () => setStep("amount") : undefined

  const amountStep = route && origin && (
    <>
      <div className="ww-deposit-sheet__head">
        <GradientText size={24} weight={700}>
          Bridge in
        </GradientText>
        <p>{savedWallet ? `From your saved wallet · ${walletName}` : from}</p>
      </div>
      <TransferWidget
        from={{
          label: "From",
          who: from,
          testId: "bridge-in-from",
          amount: (
            <input
              inputMode="decimal"
              placeholder="0"
              aria-label="Amount"
              data-testid="bridge-in-amount"
              value={amount}
              readOnly={fixedAmount !== undefined}
              onChange={(e) => setAmount(e.target.value.trim())}
            />
          ),
          note: (
            <>
              {balance !== undefined && `Balance: ${usdFigure(formatUnits(balance, inDecimals))}`}
              {balance !== undefined && fixedAmount === undefined && (
                <button
                  type="button"
                  className="zkm-btn-reset ww-pay__max"
                  onClick={() => setAmount(floorToCents(balance, inDecimals))}
                >
                  MAX
                </button>
              )}
            </>
          ),
          asset: {
            icon: <CoinIcon token={originCoin ?? landing ?? coins[0]} size={32} badge={false} />,
            symbol: origin.symbol,
            chain: chainName,
            onPick: () => setStep("chain"),
          },
        }}
        to={{
          label: "To",
          who: toLabel ?? (handle ? `${handle}.zk.money` : "Your private balance"),
          testId: "bridge-in-to",
          amount: `≈ ${landed?.amount ?? "0"}`,
          note: quote
            ? `Fee ${usdFigure(formatUnits(quote.fee, inDecimals))}`
            : quoting
            ? "Getting a quote…"
            : quoteError && "Couldn't get a quote. Check the amount and try again.",
          asset: {
            icon: <CoinIcon token={settled} size={32} />,
            symbol: settled?.symbol ?? "",
            chain: l1ChainName,
          },
        }}
      />
      {amountError(amount) && <span className="ww-pay__error">{amountError(amount)}</span>}
      {balance !== undefined && quote && quote.inputAmount > balance && (
        <span className="ww-pay__error">Balance not enough</span>
      )}
      <PrimaryGradientButton
        title="Review"
        testId="bridge-in-review"
        isDisabled={!quote || (balance !== undefined && quote.inputAmount > balance)}
        onClick={() => setStep("review")}
        className="ww-deposit-sheet__cta"
      />
    </>
  )

  const statusStep = record && (
    <>
      <div className="ww-deposit-sheet__head">
        {record.status === "pending" ? (
          <Spinner size={44} />
        ) : record.status === "filled" ? (
          <Icon name="check" size={44} color="var(--accent-green)" strokeWidth={2.5} />
        ) : (
          <Icon name="x" size={44} color="var(--accent-pink)" strokeWidth={2.5} />
        )}
        <GradientText size={24} weight={700}>
          {record.status === "pending"
            ? `Bridging your ${record.symbol}`
            : record.status === "filled"
            ? `${outFigure(BigInt(record.outputAmount))} bridged`
            : "Bridge didn't complete"}
        </GradientText>
        <p>
          {record.status === "pending"
            ? `Approved in your wallet. From ${chainName} → ${l1ChainName} → your private balance. You can close this; we'll notify you.`
            : record.status === "filled"
            ? `Your funds reached ${l1ChainName} and are on their way to your private balance${
                minutes ? `, about ${minutes} minutes` : ""
              }.`
            : `Your ${inFigure(
                BigInt(record.inputAmount),
              )} is back in your wallet on ${chainName}. Nothing left zk.money.`}
        </p>
      </div>
      {record.status === "pending" ? (
        <WaitingBlock
          title="Bridging · step 1 of 2"
          line={`${inFigure(BigInt(record.inputAmount))} left ${chainName}`}
          lastReadAt={lastReadAt}
          checking={checking}
          onCheck={() => void check(record)}
        />
      ) : record.status === "filled" ? (
        <>
          <div className="ww-deposit-sheet__status ww-deposit-sheet__status--spotted">
            <span className="ww-deposit-sheet__dot" />
            <span className="ww-deposit-sheet__status-text">
              <b>Arriving in your balance</b>
              <span>
                {outFigure(BigInt(record.outputAmount))} sent
                {landedText(BigInt(record.outputAmount)) &&
                  ` · ≈ ${landedText(BigInt(record.outputAmount))} arriving`}
                {minutes && ` · ~${minutes} min`}
              </span>
            </span>
            <Spinner size={26} />
          </div>
          <p className="ww-deposit-sheet__note">
            You can close this screen. We&apos;ll notify you when the deposit arrives.
          </p>
        </>
      ) : (
        <>
          <div className="ww-deposit-sheet__status ww-deposit-sheet__status--held">
            <span className="ww-deposit-sheet__dot" />
            <span className="ww-deposit-sheet__status-text">
              <b>What happened</b>
              <span>The route expired before it filled · no fee charged</span>
            </span>
          </div>
          <p className="ww-deposit-sheet__note">
            Try again, or deposit on {l1ChainName} with a one-time address.
          </p>
          <button
            type="button"
            className="zkm-btn-reset zkm-pressable ww-deposit__btn ww-deposit-sheet__ghost"
            onClick={() => {
              setRecord(undefined)
              setStep("amount")
            }}
          >
            Try again
          </button>
          <button
            type="button"
            className="zkm-btn-reset ww-deposit__link"
            onClick={onAddressInstead}
          >
            Show deposit address
          </button>
        </>
      )}
    </>
  )

  return (
    <Modal
      variant="bare"
      label="Bridge in"
      className="ww-deposit-warning ww-deposit-sheet ww-bridge-sheet"
      onClose={onClose}
    >
      {back && (
        <div className="ww-deposit-warning__back">
          <TopNavIconButton icon="chevron-left" ariaLabel="Back" onClick={back} />
        </div>
      )}
      <div className="ww-deposit-warning__close">
        <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />
      </div>
      {step === "amount" && amountStep}
      {step === "chain" && (
        <>
          <GradientText size={20} weight={700}>
            Select origin chain
          </GradientText>
          <PickerList
            searchLabel="Search chains"
            section="Popular chains"
            selected={String(route?.chain.chainId)}
            items={[
              {
                id: String(l1ChainId),
                icon: <ChainIcon chainId={l1ChainId} name={l1ChainName} />,
                title: l1ChainName,
                detail: "Direct deposit · no bridge fee",
              },
              ...routes.map(({ chain }) => ({
                id: String(chain.chainId),
                icon: <ChainIcon chainId={chain.chainId} name={chain.name} />,
                title: chain.name,
                detail: `~${chain.etaMinutes} min`,
              })),
            ]}
            onPick={(id) => {
              if (Number(id) === l1ChainId) return onEthereum()
              const next = routes.find((r) => r.chain.chainId === Number(id))
              setChainId(Number(id))
              if (!next?.tokens.some((t) => t.symbol === symbol && !t.comingSoon))
                setSymbol(next?.tokens.find((t) => !t.comingSoon)?.symbol)
              setStep("token")
            }}
          />
        </>
      )}
      {step === "token" && route && (
        <>
          <GradientText size={20} weight={700}>
            Select origin token
          </GradientText>
          <PickerList
            searchLabel="Search tokens"
            section="Tokens you can bridge in"
            selected={symbol}
            items={route.tokens.map((token) => {
              const address = tokenAddress(token)
              const coin = coins.find((c) => c.symbol === token.symbol)
              return {
                id: token.symbol,
                icon: coin ? (
                  <CoinIcon token={coin} size={32} badge={false} />
                ) : (
                  <ChainIcon chainId={0} name={token.symbol} />
                ),
                title: tokenName(token.symbol),
                tag: token.symbol,
                detail: `${route.chain.name} · ${address ? shortL1Addr(address) : "native"}`,
                comingSoon: token.comingSoon,
              }
            })}
            onPick={(next) => {
              setSymbol(next)
              setStep("amount")
            }}
          />
        </>
      )}
      {step === "review" && quote && landing && origin && (
        <>
          <div className="ww-deposit-sheet__head">
            <span className="ww-deposit-coin__icon" aria-hidden>
              <Icon name="arrow-up" size={28} color="#fff" />
            </span>
            <GradientText size={24} weight={700}>
              Bridge in
            </GradientText>
          </div>
          <MoveReview
            to={handle ? `${handle}.zk.money` : "Your private balance"}
            toDetail="Your private balance"
            token={`${origin.symbol} → ${settled?.symbol ?? landing.symbol}`}
            send={`${outFigure(quote.outputAmount)} ≈ ${landedText(quote.outputAmount) ?? ""}`}
            feeLabel="Bridge fee"
            fee={usdFigure(formatUnits(quote.fee, inDecimals))}
            total={inFigure(quote.inputAmount)}
            network={
              <>
                {chainName} → {l1ChainName}
                {minutes && <small> · arrives in ~{minutes} min</small>}
              </>
            }
          />
          <PrimaryGradientButton
            title={sending ? "Confirm in your wallet…" : "Bridge in"}
            testId="bridge-in-send"
            isDisabled={sending}
            onClick={() => void send()}
            className="ww-deposit-sheet__cta"
          />
        </>
      )}
      {step === "status" && statusStep}
    </Modal>
  )
}
