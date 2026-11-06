import { useMemo, useRef, useState } from "react"
import {
  createPublicClient,
  erc20Abi,
  formatUnits,
  http,
  isAddressEqual,
  type Address,
  type Hex,
} from "viem"
import {
  acrossBelowFee,
  WalletError,
  bridgeInReported,
  bridgeInSentAs,
  isBridgeInPending,
  readBridgeIn,
  useLookup,
  useStore,
  type BridgeInProvider,
  type BridgeInQuote,
  type BridgeInRecord,
  upsertDepositL1WalletContact,
} from "@obsidion/front-core"
import type { ConfigBridge } from "@obsidion/config-client"
import { useConfig } from "wagmi"
import { GradientText, Icon, Spinner } from "@obsidion/web-ds"
import { CornerButton } from "../../ui/flow/CornerButton/CornerButton"
import { Modal } from "../../ui/Modal"
import { PickerList } from "../../ui/PickerList"
import { ChainIcon } from "../../ui/ChainIcon"
import { floorTo, shortL1Addr, usdFigure } from "../../ui/format"
import { coinFigure, displayDecimals } from "../../ui/coinDecimals"
import { showReportableError } from "../../errors/errorModal"
import { useSession } from "../../session/session"
import { useScreenFlow } from "../../ui/useScreenFlow"
import { CoinIcon, OriginTokenIcon } from "./DepositAddressSheet/DepositAddressSheet"
import { AmountStep } from "../../ui/flow/AmountStep/AmountStep"
import amountCopy from "../../ui/flow/AmountStep/AmountStep.copy"
import { DepositReview } from "./DepositReview/DepositReview"
import reviewCopy from "./DepositReview/DepositReview.copy"
import { BridgeInStatus, bridgeInStatusSheet, bridgeInUnits } from "./BridgeInStatus/BridgeInStatus"
import {
  bridgeChainFor,
  bridgeCharged,
  bridgeFeeUsd,
  bridgeLanding,
  bridgeRefusedFee,
  bridgeSize,
  bridgeUsdValue,
  bridgeRoutes,
  isNativeToken,
  isUnreachable,
  originChainReader,
  tokenAddress,
} from "./bridgeChains"
import { getL1Clients, isWalletRejection, type useL1Wallet } from "../../session/l1Wallet"
import type { DepositTokenOption } from "../sipa/loadDepositFacts"
import { keepCarried } from "./DepositFromWalletModal/DepositFromWalletModal"
import type { AmountCarry } from "./DepositFromWalletModal/DepositFromWalletModal"
import { tokenName } from "../token/tokenName"
import { fmt } from "../../lib/fmt"
import copy from "./sendFromWallet.copy"
import { mockDeposit } from "../../dev/mockDeposit"
import { mockPay } from "../../dev/mockPay"

type Step = "amount" | "chain" | "token" | "progress" | "status"
/** How deep each step sits, for the direction it swaps in from. */
const STEP_DEPTH: Record<Step, number> = {
  amount: 0,
  chain: 1,
  token: 2,
  progress: 1,
  status: 3,
}

/** A saved wallet's account is not the one connected: switch in the wallet, or bridge from the connected one. */
export function SwitchAccountModal({
  walletName,
  saved,
  connected,
  onUseConnected,
  onBack,
  onClose,
}: {
  walletName: string
  saved: Address
  connected: Address
  onUseConnected: () => void
  onBack?: () => void
  onClose: () => void
}) {
  return (
    <Modal
      variant="bare"
      label={fmt(copy.switchAccount.title, { wallet: walletName })}
      className="ww-deposit-warning ww-deposit-sheet"
      onClose={onClose}
    >
      {onBack && (
        <div className="ww-deposit-warning__back">
          <CornerButton kind="back" onClick={onBack} />
        </div>
      )}
      <div className="ww-deposit-warning__close">
        <CornerButton kind="close" onClick={onClose} />
      </div>
      <div className="ww-deposit-sheet__head ww-deposit-switch__head">
        <Icon name="refresh" size={44} color="var(--accent-gold)" />
        <div className="ww-deposit-switch__text">
          <GradientText size={24} weight={700}>
            {fmt(copy.switchAccount.title, { wallet: walletName })}
          </GradientText>
          <p className="ww-deposit-sheet__sub--sm">
            {fmt(copy.switchAccount.body, { wallet: walletName })}
          </p>
        </div>
      </div>
      <div className="ww-deposit-sheet__status ww-deposit-sheet__status--pending">
        <Spinner size={14} color="var(--accent-gold)" />
        <span className="ww-deposit-sheet__status-text">
          <b>{copy.switchAccount.accounts}</b>
          <span>
            {fmt(copy.switchAccount.pair, {
              saved: shortL1Addr(saved),
              connected: shortL1Addr(connected),
            })}
          </span>
        </span>
      </div>
      <div className="ww-deposit-switch__foot">
        <p className="ww-deposit-sheet__note">
          {fmt(copy.switchAccount.note, { wallet: walletName })}
        </p>
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-deposit__btn ww-deposit-sheet__ghost"
          data-testid="bridge-in-use-connected"
          onClick={onUseConnected}
        >
          {copy.switchAccount.useConnected}
        </button>
      </div>
    </Modal>
  )
}

/** A bridge-in quote's answer: the quote, or the refusal or failure it came back with. */
type BridgeInAnswer =
  | { quote: BridgeInQuote; error?: undefined }
  | { quote?: undefined; error: unknown }

/** The quote shown for one typed request: the lookup's answer, or a review's or send's quote. */
interface HeldQuote {
  key?: string
  /** The lookup answer applied last. */
  answer?: BridgeInAnswer
  quote?: BridgeInQuote
  quoteError?: { error: unknown }
  /** The send's fresh quote came back worse than the review: the review shows it instead. */
  repriced?: boolean
  /** The last quote per origin, its fee shown faded while the next quote is out. */
  lastQuote?: { origin: string; quote: BridgeInQuote }
  /** A review's quote, not yet acted on: the review opens where it fits the balance. */
  reviewed?: BridgeInQuote
}

/** How far the send's fresh quote may be worse than the review before the review shows it. */
const REPRICE_PERCENT = 1n

/**
 * Bridge in from a wallet on another chain: the bridge swaps into DAI and pays a fresh deposit
 * address on L1 exactly the amount asked, the fee on top, and the deposit carries on from there. Picking Ethereum hands
 * back to the direct deposit.
 */
export function BridgeInModal({
  bridge,
  provider,
  account: connected,
  l1,
  walletName,
  walletLabel,
  handle,
  toLabel,
  title = copy.bridgeTitle,
  fixedAmount,
  l1ChainId,
  l1ChainName,
  coins,
  origin: picked,
  arriving,
  needed,
  carry,
  recipient,
  onSent,
  onRetry,
  onEthereum,
  onChangeOrigin,
  depositMinutes,
  onBack,
  onChangeWallet,
  onClose,
}: {
  bridge: ConfigBridge
  provider: BridgeInProvider
  /** The connected account; none once the wallet left, until one connects again. */
  account: Address | null
  /** The connected wallet: set, the From row connects one when none is. */
  l1?: ReturnType<typeof useL1Wallet>
  walletName: string
  /** Names the connected account in place of `walletName`, such as a saved wallet's. */
  walletLabel?: string
  handle?: string
  /** Who the bridge pays, where it is not this wallet: a request's payee. Nothing is saved for it. */
  toLabel?: string
  /** The sheet's title on every step; a payment names whom it pays. */
  title?: string
  /** What must land, where the amount is not the payer's to choose: a fixed request's gross. */
  fixedAmount?: string
  l1ChainId: number
  l1ChainName: string
  /** The L1 deposit tokens; every bridge-in lands as the one the sweep deposits unswapped. */
  coins: DepositTokenOption[]
  /** The chain and token to start from, where they were picked before this sheet. */
  origin?: { chainId: number; symbol: string }
  /** What reaches the private balance for `amount` landing as `token`. */
  arriving: (
    token: DepositTokenOption,
    amount: bigint,
  ) => { amount: string; symbol: string } | undefined
  /** What must land as `token` for `amount` to reach the private balance: `arriving` reversed. */
  needed?: (token: DepositTokenOption, amount: bigint) => bigint | undefined
  /** The amount typed on another sheet, which this one starts from and keeps. */
  carry?: AmountCarry
  /** A fresh deposit address for this bridge-in. */
  recipient: () => Promise<Address | undefined>
  /** The address was paid by the bridge call in `originTxHash`. */
  onSent: (originTxHash: Hex) => void
  /** A bridge that came back: start the deposit over from its first step. */
  onRetry: () => void
  onEthereum: () => void
  /** Where the chain and token were picked before this sheet: changing them goes back there. */
  onChangeOrigin?: () => void
  /** Minutes the Ethereum deposit takes after the fill; unknown, the bridge leg shows alone. */
  depositMinutes?: number
  /** Leaves the amount step for the step before this sheet. */
  onBack?: () => void
  /** Opens the flow's wallet picker from the From row. */
  onChangeWallet?: () => void
  onClose: () => void
}) {
  const wagmi = useConfig()
  const landing = bridgeLanding(coins)
  const routes = useMemo(() => bridgeRoutes(bridge, landing), [bridge, landing])
  // Dev `/deposit?mock=` or `/pay/<tag>?mock=` starts at the mocked step, with the origin balance
  // it would read.
  const { page } = useSession()
  const seed = import.meta.env.DEV
    ? (toLabel ? mockPay(page) : mockDeposit(page))?.seed?.bridge
    : undefined
  const [step, setStep] = useState<Step>(seed?.step ?? "amount")
  const [chainId, setChainId] = useState(picked?.chainId ?? routes[0]?.chain.chainId)
  const route = routes.find((r) => r.chain.chainId === chainId) ?? routes[0]
  const [symbol, setSymbol] = useState(
    picked?.symbol ?? route?.tokens.find((t) => !t.comingSoon)?.symbol,
  )
  // A flow picks the origin above the sheet.
  const pickedKey = picked && `${picked.chainId}:${picked.symbol}`
  const [followed, setFollowed] = useState(pickedKey)
  if (followed !== pickedKey) {
    setFollowed(pickedKey)
    if (picked) {
      setChainId(picked.chainId)
      setSymbol(picked.symbol)
    }
  }
  const origin = route?.tokens.find((t) => t.symbol === symbol && !t.comingSoon)
  const originCoin = coins.find((c) => c.symbol === symbol)
  const [initial] = useState(() => carry?.get())
  const [amount, setAmount] = useState(fixedAmount ?? initial?.amount ?? "")
  // Which field was typed: the other follows from the quote.
  const [side, setSide] = useState<"from" | "to">(initial?.side ?? "from")
  // MAX sticks until the amount is edited.
  const [maxed, setMaxed] = useState(false)
  // The quote or refusal shown for the request typed now, and the last quote per origin.
  const [held, setHeld] = useState<HeldQuote>({})
  const { quote, quoteError, lastQuote, repriced = false } = held
  // The send stopped on a chain read the RPC refused or never answered.
  const [unreachable, setUnreachable] = useState(false)
  const [sending, setSending] = useState(seed?.sending ?? false)
  // The depositor a send started from, kept once bridged, whatever the wallet switches to.
  const [sentFrom, setSentFrom] = useState<Address>()
  const account = sentFrom ?? connected
  // The bridge call's hash, once the wallet returns it: the sheet never sends again.
  const bridged = useRef<Hex | undefined>(undefined)
  const paying = toLabel !== undefined
  // The bridge-in sent from this sheet; the session's tracker follows a saved one, this sheet a payment.
  const session = useSession()
  const [sent, setSent] = useState<BridgeInRecord | undefined>(seed?.record)
  const tracked = useStore(session.bridgeIns.list, ({ records }) =>
    paying ? undefined : records.find((r) => bridgeInSentAs(r, sent?.originTxHash)),
  )
  const record = tracked ?? sent
  // A journey mock plays its seeded record through each phase.
  const [seededLanded, setSeededLanded] = useState(seed?.landed)
  useScreenFlow(seed?.journey, (live) => ({
    start(signal) {
      if (!live()) return
      const filled = setTimeout(
        () => setSent((r) => r && { ...r, status: "filled", endTime: Date.now() }),
        4_000,
      )
      const landed = setTimeout(() => setSeededLanded(true), 10_000)
      signal.addEventListener("abort", () => {
        clearTimeout(filled)
        clearTimeout(landed)
      })
    },
  }))

  const routeChain = route?.chain
  const originChain = useMemo(() => routeChain && bridgeChainFor(routeChain), [routeChain])
  const originAddress = origin && tokenAddress(origin)
  // The origin wallet's balance of the picked token, and its decimals there.
  const native = !!originAddress && isNativeToken(originAddress)
  const originReader = () => createPublicClient({ chain: originChain, transport: http() })
  const balanceRead = useLookup(
    !seed && originChain && originAddress && account
      ? `${originChain.id}:${originAddress}:${account}`
      : undefined,
    () =>
      native
        ? originReader().getBalance({ address: account! })
        : originReader().readContract({
            address: originAddress!,
            abi: erc20Abi,
            functionName: "balanceOf",
            args: [account!],
          }),
    { delayMs: 0 },
  )
  const decimalsRead = useLookup(
    !seed && originChain && originAddress && !native && account
      ? `${originChain.id}:${originAddress}`
      : undefined,
    () =>
      originReader().readContract({
        address: originAddress!,
        abi: erc20Abi,
        functionName: "decimals",
      }),
    { delayMs: 0 },
  )
  const balance = seed
    ? seed.balance
    : balanceRead.status === "answered"
    ? balanceRead.value
    : undefined
  // The last decimals read hold until the next token's are, or while no wallet is connected.
  const [heldDecimals, setHeldDecimals] = useState(seed?.decimals)
  const originDecimals = seed
    ? seed.decimals
    : !originChain || !originAddress
    ? undefined
    : !account
    ? heldDecimals
    : native
    ? originChain.nativeCurrency.decimals
    : decimalsRead.status === "answered"
    ? decimalsRead.value
    : heldDecimals
  if (originDecimals !== heldDecimals) setHeldDecimals(originDecimals)
  if (fixedAmount === undefined) keepCarried(carry, { amount, side })

  // The quote's input and fee are in the origin token's units; what lands is in the landing's.
  const inDecimals = originDecimals ?? originCoin?.decimals ?? 6
  const outDecimals = landing?.decimals ?? 18
  const size = bridgeSize({
    amount,
    side,
    fixedAmount,
    maxed,
    balance,
    inDecimals,
    outDecimals,
    needed: landing && needed ? (atomic) => needed(landing, atomic) : undefined,
  })
  const {
    toTyped,
    exactOutput,
    sendsAll,
    error: typedError,
    typed: typedAtomic,
    output: outputAtomic,
  } = size
  const fromPlaces = displayDecimals(symbol ?? "")
  // MAX shows the balance to the coin's display decimals and sends all of it.
  const maxText = balance !== undefined ? floorTo(balance, inDecimals, fromPlaces) : undefined
  if (sendsAll && maxText !== amount) setAmount(maxText!)
  // The most the wallet is charged, which the review shows as From.
  const charged = (q: BridgeInQuote) => bridgeCharged(q, fixedAmount !== undefined)
  const lands = exactOutput ? outputAtomic : quote?.outputAmount
  const landed = landing && lands ? arriving(landing, lands) : undefined
  const settled = coins.find((c) => c.symbol === (landed?.symbol ?? landing?.symbol)) ?? coins[0]
  const landedText = (atomic: bigint) => {
    const next = landing && arriving(landing, atomic)
    return next ? `${next.amount} ${next.symbol}` : undefined
  }

  // A quote for what was typed, priced to a placeholder recipient until the address is taken.
  const quoteTyped = (depositor: Address) =>
    provider.quote({
      originChainId: route!.chain.chainId,
      inputToken: originAddress!,
      destinationChainId: l1ChainId,
      outputToken: landing!.address as Address,
      ...size.request!,
      depositor,
      recipient: depositor,
    })
  // The newest review asked for; only its answer is kept.
  const asked = useRef(0)
  const quoteKey =
    route && originAddress && landing && typedAtomic && outputAtomic && account
      ? `${route.chain.chainId}:${originAddress}:${landing.address}:${typedAtomic}:${outputAtomic}:${exactOutput}:${account}:${l1ChainId}`
      : undefined
  const quoteRead = useLookup(
    quoteKey,
    (): Promise<BridgeInAnswer> =>
      quoteTyped(account!).then(
        (next) => ({ quote: next }),
        (e: unknown) => {
          console.warn("[bridge-in] quote failed", e)
          return { error: e }
        },
      ),
    { delayMs: 400 },
  )
  const quoting = quoteRead.status === "waiting"
  if (held.key !== quoteKey) setHeld({ key: quoteKey, lastQuote })
  else if (quoteRead.status === "answered" && quoteRead.value !== held.answer) {
    const answer = quoteRead.value
    setHeld(
      answer.quote
        ? {
            ...held,
            answer,
            quote: answer.quote,
            lastQuote: { origin: `${route!.chain.chainId}:${originAddress}`, quote: answer.quote },
          }
        : { ...held, answer, quoteError: { error: answer.error } },
    )
  } else if (held.reviewed) {
    setHeld({ ...held, reviewed: undefined })
    // Grown past the balance, the amount step shows it short.
    if (balance === undefined || charged(held.reviewed) <= balance) setStep("progress")
  }

  // Typed in To, the review shows a quote taken now for exactly that amount.
  const [reviewing, setReviewing] = useState(false)
  const review = async () => {
    setHeld((h) => ({ ...h, repriced: false }))
    if (!toTyped) return setStep("progress")
    if (!account) return
    const id = ++asked.current
    const key = quoteKey
    const origin = `${route!.chain.chainId}:${originAddress}`
    setReviewing(true)
    try {
      const next = await quoteTyped(account)
      if (id !== asked.current) return
      setHeld((h) =>
        h.key === key
          ? { ...h, quote: next, lastQuote: { origin, quote: next }, reviewed: next }
          : h,
      )
    } catch (e) {
      console.warn("[bridge-in] quote failed", e)
      if (id !== asked.current) return
      setHeld((h) => (h.key === key ? { ...h, quote: undefined, quoteError: { error: e } } : h))
    } finally {
      setReviewing(false)
    }
  }

  /** Saves the sent bridge-in, where it is not a payment, and shows its status. Never throws. */
  const track = async (record: BridgeInRecord) => {
    setSent(record)
    payment.follow(record)
    setStep("status")
    const saving = paying ? undefined : session.bridgeIns.create(record)
    // The origin wallet joins the saved wallets, as a deposit's funder does. Never throws.
    if (!paying && session.contacts)
      void upsertDepositL1WalletContact(session.contacts, {
        address: record.depositor,
        walletName: l1?.walletName ?? undefined,
        lastUsedAt: Date.now(),
      })
    try {
      onSent(record.originTxHash)
    } catch (e) {
      console.warn("[bridge-in] onSent failed", e)
    }
    if (!saving) return
    try {
      await saving
      void session.wake(session.tasks.bridgeInTracker)
    } catch (e) {
      showReportableError(e, "deposit:bridge-in")
    }
  }

  const send = async () => {
    const reviewed = quote
    if (
      bridged.current ||
      !account ||
      !reviewed ||
      !route ||
      !originAddress ||
      !landing ||
      !originChain
    )
      return
    setSending(true)
    setSentFrom(account)
    setHeld((h) => ({ ...h, repriced: false }))
    setUnreachable(false)
    try {
      const to = await recipient()
      if (!to) return
      // A deposit sends exactly the review's From, a request lands exactly its amount.
      const quoteSend = () =>
        provider.quote({
          originChainId: route.chain.chainId,
          inputToken: originAddress,
          destinationChainId: l1ChainId,
          outputToken: landing.address as Address,
          ...(fixedAmount !== undefined
            ? { outputAmount: outputAtomic! }
            : { inputAmount: reviewed.inputAmount }),
          depositor: account,
          recipient: to,
        })
      const worse = (q: BridgeInQuote) =>
        q.maxInputAmount * 100n > charged(reviewed) * (100n + REPRICE_PERCENT) ||
        (fixedAmount === undefined &&
          q.outputAmount * 100n < reviewed.outputAmount * (100n - REPRICE_PERCENT)) ||
        (balance !== undefined && q.maxInputAmount > balance)
      const reprice = (q: BridgeInQuote) => setHeld((h) => ({ ...h, quote: q, repriced: true }))
      let fresh = await quoteSend()
      if (worse(fresh)) return reprice(fresh)
      const { walletClient, chain } = await getL1Clients(wagmi, route.chain.chainId, account)
      const reader = createPublicClient({ chain: originChain, transport: http() })
      let call = fresh.txs.at(-1)
      if (!call) return
      const approvals = fresh.txs.slice(0, -1)
      // Approvals move nothing: each one lands before the next.
      for (const tx of approvals) {
        const hash = await walletClient.sendTransaction({
          account,
          chain,
          to: tx.to,
          data: tx.data,
          value: tx.value,
        })
        const receipt = await reader.waitForTransactionReceipt({ hash })
        if (receipt.status !== "success")
          throw new WalletError("tx.failed", `Approval ${hash} reverted`)
      }
      // The bridge call reverts about a minute after its quote: the approvals' time is not spent
      // from it. Its own approvals are ignored, as the ones just granted cover it.
      if (approvals.length > 0) {
        const approved = fresh
        fresh = await quoteSend()
        call = fresh.txs.at(-1)
        if (
          !call ||
          worse(fresh) ||
          fresh.maxInputAmount > approved.maxInputAmount ||
          !isAddressEqual(call.to, approved.txs.at(-1)!.to)
        )
          return reprice(fresh)
      }
      // Lets the tracker find a sped-up resend should the RPC never see this call.
      const nonceHint = await reader
        .getTransactionCount({ address: account, blockTag: "pending" })
        .catch(() => undefined)
      const hash = await walletClient.sendTransaction({
        account,
        chain,
        to: call.to,
        data: call.data,
        value: call.value,
      })
      bridged.current = hash
      await track({
        originTxHash: hash,
        originChainId: route.chain.chainId,
        depositor: account,
        recipient: to,
        symbol: origin?.symbol ?? landing.symbol,
        inputAmount: fresh.inputAmount.toString(),
        outputAmount: fresh.outputAmount.toString(),
        fee: fresh.fee.toString(),
        ...(feeDollars(fresh) !== undefined && { feeUsd: feeDollars(fresh) }),
        inputDecimals: inDecimals,
        outputSymbol: landing.symbol,
        outputDecimals: outDecimals,
        status: "pending",
        startTime: Date.now(),
        call: { to: call.to, data: call.data },
        nonceHint,
        ...(fresh.expiresAt !== undefined && { quoteExpiresAt: fresh.expiresAt }),
      })
    } catch (e) {
      if (isUnreachable(e)) setUnreachable(true)
      else if (!isWalletRejection(e)) showReportableError(e, "deposit:bridge-in")
    } finally {
      setSending(false)
      if (!bridged.current) setSentFrom(undefined)
    }
  }

  // Another depositor needs its own quote and balance: a review goes back to the amount.
  const [depositor, setDepositor] = useState(account)
  if (depositor !== account) {
    setDepositor(account)
    if (step === "progress") setStep("amount")
  }

  // A payment's status is read here while the sheet is open: at once for each record it shows,
  // then every 10s. Nothing is saved on this device.
  const originReads = useMemo(() => originChainReader(() => bridge.chains), [bridge])
  const { pace } = session.page
  const payment = useScreenFlow({ paying, sent, provider, originReads }, (live) => {
    let shown: AbortSignal | undefined
    // The record the sheet shows; a read of an older one is dropped.
    let latest: BridgeInRecord | undefined
    const read = async (): Promise<void> => {
      const reading = latest
      const { paying: reads, provider: bridgeIn, originReads: origin } = live()
      if (!reads || !reading || !isBridgeInPending(reading)) return
      try {
        const { record, status } = await readBridgeIn(reading, { provider: bridgeIn, origin })
        if (shown?.aborted || latest !== reading) return
        const next = bridgeInReported(record, status, Date.now()) ?? record
        if (next === reading) return
        setSent(next)
        follow(next)
      } catch (e) {
        console.warn("[bridge-in] payment status read failed", e)
      }
    }
    const follow = (record: BridgeInRecord | undefined) => {
      latest = record
      void read()
    }
    return {
      start(signal: AbortSignal) {
        shown = signal
        follow(live().sent)
        signal.addEventListener("abort", pace.every(10_000, read))
      },
      follow,
    }
  })

  const inFigure = (atomic: bigint) => coinFigure(formatUnits(atomic, inDecimals), symbol ?? "")
  // A dollar coin reads in dollars; ETH or BTC reads in its own units.
  const dollars = coins.some((c) => c.symbol === symbol)
  /** The fee in dollars, decimal: a dollar coin's own, else the provider's price or the quote's rate. */
  const feeDollars = (q: BridgeInQuote) =>
    dollars ? formatUnits(q.fee, inDecimals) : bridgeFeeUsd(q, outDecimals)
  const totalValue = (q: BridgeInQuote) => {
    const usd = dollars
      ? formatUnits(charged(q), inDecimals)
      : bridgeUsdValue(q, charged(q), outDecimals)
    return usd !== undefined ? usdFigure(usd) : inFigure(charged(q))
  }
  const feeValue = (q: BridgeInQuote) => {
    const usd = feeDollars(q)
    return usd !== undefined ? usdFigure(usd) : inFigure(q.fee)
  }
  const chainName = route?.chain.name ?? ""
  const from = account
    ? fmt(copy.from, { wallet: walletName, address: shortL1Addr(account) })
    : copy.noWallet
  const changeable = !sending && !sentFrom && step !== "status"
  const fromPick = account
    ? changeable && onChangeWallet && { testId: "bridge-in-change-wallet", onPick: onChangeWallet }
    : l1 && { testId: "bridge-in-connect-wallet", onPick: () => void l1.connect() }
  const back =
    step === "chain" || step === "token" || (step === "progress" && !sending)
      ? () => setStep("amount")
      : step === "amount"
      ? onBack
      : undefined
  const typeFrom = (next: string) => {
    setMaxed(false)
    setSide("from")
    setAmount(next)
  }
  const typeTo = (next: string) => {
    setMaxed(false)
    setSide("to")
    setAmount(next)
  }
  const fromShown = toTyped
    ? quote
      ? floorTo(charged(quote), inDecimals, fromPlaces)
      : ""
    : amount
  const toShown = toTyped ? amount : landed?.amount.replace(/,/g, "") ?? ""
  const short = balance !== undefined && !!quote && charged(quote) > balance
  const feeOrigin = route && originAddress && `${route.chain.chainId}:${originAddress}`
  const feeQuote =
    quote ?? (quoting && lastQuote && lastQuote.origin === feeOrigin ? lastQuote.quote : undefined)

  const fixed = fixedAmount !== undefined
  const refusedFee = bridgeRefusedFee({
    refused: quoteError && acrossBelowFee(quoteError.error),
    typed: typedAtomic,
    output: outputAtomic,
    exactOutput,
    dollars,
    inDecimals,
    outDecimals,
    rate: lastQuote?.quote,
    symbol: symbol ?? "",
  })
  // The amount cannot cover the bridge's fee: nothing lands, or Across says so.
  const belowFee = (!!quote && quote.outputAmount <= 0n) || refusedFee !== undefined
  const belowFeeFigure = refusedFee ?? (quote && feeValue(quote))
  const amountStep = route && origin && (
    <AmountStep
      title={title}
      pill={
        account ? { name: walletLabel ?? walletName, address: shortL1Addr(account) } : undefined
      }
      subtitle={from}
      send={{
        who: !account && l1 ? copy.connect : from,
        onPickWho: fromPick ? fromPick.onPick : undefined,
        whoTestId: fromPick ? fromPick.testId : undefined,
        testId: "bridge-in-from",
        inputTestId: "bridge-in-amount",
        value: fromShown,
        onChange: fixed ? undefined : typeFrom,
        note:
          account && fixed && quote
            ? fmt(copy.youSend, { amount: inFigure(charged(quote)) })
            : undefined,
        balance: account
          ? { figure: coinFigure(maxText ?? "0", symbol ?? ""), loading: balance === undefined }
          : undefined,
        max:
          account && !fixed
            ? {
                disabled: maxText === undefined,
                onClick: () => {
                  if (maxText === undefined) return
                  typeFrom(maxText)
                  setMaxed(true)
                },
              }
            : undefined,
        asset: {
          icon: <OriginTokenIcon symbol={origin.symbol} coins={coins} />,
          symbol: origin.symbol,
          chain: chainName,
          onPick: onChangeOrigin ?? (() => setStep("chain")),
        },
      }}
      receive={{
        who: toLabel ?? (handle ? fmt(copy.to, { handle }) : copy.toFallback),
        testId: "bridge-in-to",
        inputTestId: "bridge-in-receive",
        value: fixed ? landed?.amount ?? "0" : toShown,
        onChange: fixed ? undefined : typeTo,
        // Every bridge is quoted: what lands follows from a typed From.
        approx: !fixed && side === "from",
        fee: !typedAtomic
          ? "none"
          : refusedFee !== undefined
          ? { figure: refusedFee }
          : feeQuote
          ? { figure: feeValue(feeQuote), stale: !quote }
          : quoteError
          ? { error: copy.quoteFailed }
          : "unknown",
        asset: {
          icon: <CoinIcon token={settled} size={32} />,
          symbol: settled?.symbol ?? "",
          chain: l1ChainName,
        },
      }}
      errors={[typedError, short && copy.short].filter((e): e is string => !!e)}
      disabledHint={
        belowFee && belowFeeFigure ? fmt(amountCopy.belowFee, { fee: belowFeeFigure }) : undefined
      }
      button={{
        title: copy.review,
        testId: "bridge-in-review",
        disabled: !quote || short || belowFee,
        loading: reviewing,
        onClick: () => void review(),
      }}
    />
  )

  const progressStep = quote && landing && origin && (
    <DepositReview
      icon={
        <CoinIcon
          token={originCoin ?? landing}
          chain={route && { chainId: route.chain.chainId, name: chainName }}
        />
      }
      title={title}
      from={from}
      to={toLabel ?? (handle ? fmt(copy.to, { handle }) : copy.toFallback)}
      toDetail={!toLabel && handle ? copy.toFallback : undefined}
      token={[
        {
          label: origin.symbol,
          icon: <OriginTokenIcon symbol={origin.symbol} coins={coins} size={16} />,
        },
        ...(origin.symbol === (settled?.symbol ?? landing.symbol)
          ? []
          : [
              {
                label: settled?.symbol ?? landing.symbol,
                icon: <CoinIcon token={settled ?? landing} size={16} badge={false} />,
              },
            ]),
      ]}
      send={inFigure(charged(quote))}
      receive={landedText(quote.outputAmount) ?? "…"}
      feeUsd={feeValue(quote)}
      totalUsd={totalValue(quote)}
      network={{
        hops: [chainName, l1ChainName],
        arrivesInMinutes: Math.max(1, Math.ceil(quote.fillSeconds / 60) + (depositMinutes ?? 0)),
      }}
      callout={sending ? reviewCopy.approve : undefined}
      notices={
        <>
          {repriced && (
            <p className="ww-deposit-sheet__note" role="status" data-testid="bridge-in-repriced">
              {copy.progress.repriced}
            </p>
          )}
          {unreachable && (
            <p className="ww-deposit-sheet__note" role="status" data-testid="bridge-in-unreachable">
              {fmt(copy.progress.unreachable, { network: chainName })}
            </p>
          )}
        </>
      }
      button={{
        title: copy.bridgeButton,
        testId: "bridge-in-send",
        loading: sending,
        onClick: () => void send(),
      }}
    />
  )

  const recordChain = record && routes.find((r) => r.chain.chainId === record.originChainId)?.chain
  const statusStep = record && (
    <BridgeInStatus
      record={record}
      units={bridgeInUnits(record, {
        inDecimals,
        outDecimals,
        outSymbol: landing?.symbol ?? "",
      })}
      coins={coins}
      chainName={recordChain?.name ?? chainName}
      l1ChainName={l1ChainName}
      arriving={landedText(BigInt(record.outputAmount))}
      payee={toLabel}
      fillMinutes={quote ? Math.max(1, Math.ceil(quote.fillSeconds / 60)) : seed?.fillMinutes}
      depositMinutes={seed?.depositMinutes ?? depositMinutes}
      landed={seededLanded}
      onTryAgain={onRetry}
      onClose={onClose}
    />
  )

  return (
    <Modal
      variant="bare"
      label={title}
      className={`ww-deposit-warning ww-deposit-sheet ww-bridge-sheet${
        step === "status" ? ` ${bridgeInStatusSheet}` : ""
      }`}
      step={step}
      stepDepth={STEP_DEPTH[step]}
      onClose={onClose}
    >
      {back && (
        <div className="ww-deposit-warning__back">
          <CornerButton kind="back" onClick={back} />
        </div>
      )}
      <div className="ww-deposit-warning__close">
        <CornerButton kind="close" onClick={onClose} />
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
              return {
                id: token.symbol,
                icon: <OriginTokenIcon symbol={token.symbol} coins={coins} />,
                title: tokenName(token.symbol),
                tag: token.symbol,
                detail: `${route.chain.name} · ${
                  isNativeToken(address) ? "native" : shortL1Addr(address)
                }`,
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
      {step === "progress" && progressStep}
      {step === "status" && statusStep}
    </Modal>
  )
}
